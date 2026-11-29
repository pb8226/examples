"""Memorize one frozen batch. This is the first runnable training step.

    pip install torch
    python train.py

Train loss should fall from about ln(128) = 4.85 toward 0. A second batch,
drawn once and never trained on, must not fall with it. Once the model has
memorized, that fresh loss climbs past 4.85: a confident wrong guess costs
more than a uniform one. The block is pre-norm, RMSNorm, rotary, SwiGLU.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import torch
import torch.nn as nn
import torch.nn.functional as F


@dataclass(frozen=True)
class Config:
    vocab: int = 128
    context: int = 64
    batch: int = 8
    layers: int = 2
    width: int = 128
    heads: int = 4
    steps: int = 400
    lr: float = 3e-3
    seed: int = 0
    rope_base: float = 10_000.0


def main() -> None:
    cfg = Config()
    torch.manual_seed(cfg.seed)
    device = torch.device("cpu")
    model = DecoderLM(cfg).to(device)
    train_ids = frozen_batch(cfg, seed=cfg.seed, device=device)
    fresh_ids = frozen_batch(cfg, seed=cfg.seed + 1, device=device)

    # Weight decay stays at 0 so this run is allowed to memorize. A real
    # pretrain sets it near 0.1.
    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=cfg.lr,
        betas=(0.9, 0.95),
        weight_decay=0.0,
    )

    n_params = sum(p.numel() for p in model.parameters())
    print(f"parameters {n_params:,}   uniform loss {math.log(cfg.vocab):.3f}")

    for step in range(1, cfg.steps + 1):
        optimizer.zero_grad(set_to_none=True)
        train_loss = next_token_loss(model(train_ids), train_ids)
        train_loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        if step == 1 or step % 50 == 0:
            fresh_loss = held_out_loss(model, fresh_ids)
            print(f"step {step:4d}   train {train_loss.item():.3f}   fresh {fresh_loss:.3f}")


def frozen_batch(cfg: Config, seed: int, device: torch.device) -> torch.Tensor:
    generator = torch.Generator(device="cpu")
    generator.manual_seed(seed)
    token_ids = torch.randint(
        low=0,
        high=cfg.vocab,
        size=(cfg.batch, cfg.context),
        generator=generator,
    )
    return token_ids.to(device)


def next_token_loss(logits: torch.Tensor, token_ids: torch.Tensor) -> torch.Tensor:
    """Position t is scored against the token at t + 1. The last column has no target."""
    vocab = logits.size(-1)
    predicted = logits[:, :-1, :].reshape(-1, vocab)
    target = token_ids[:, 1:].reshape(-1)
    return F.cross_entropy(predicted, target)


@torch.no_grad()
def held_out_loss(model: nn.Module, token_ids: torch.Tensor) -> float:
    return next_token_loss(model(token_ids), token_ids).item()


class DecoderLM(nn.Module):
    def __init__(self, cfg: Config) -> None:
        super().__init__()
        self.embed = nn.Embedding(cfg.vocab, cfg.width)
        self.blocks = nn.ModuleList(Block(cfg) for _ in range(cfg.layers))
        self.norm = RMSNorm(cfg.width)
        self.head = nn.Linear(cfg.width, cfg.vocab, bias=False)
        self.apply(_init_weights)

    def forward(self, token_ids: torch.Tensor) -> torch.Tensor:
        hidden = self.embed(token_ids)
        for block in self.blocks:
            hidden = block(hidden)
        return self.head(self.norm(hidden))


def _init_weights(module: nn.Module) -> None:
    if isinstance(module, (nn.Linear, nn.Embedding)):
        # Truncated normal, std 0.02, cut at three standard deviations. Same
        # scale OLMo 2 uses. RMSNorm gains are left at their default of 1.
        nn.init.trunc_normal_(module.weight, mean=0.0, std=0.02, a=-0.06, b=0.06)


class Block(nn.Module):
    """Pre-norm residual block. The skip connection is the addition."""

    def __init__(self, cfg: Config) -> None:
        super().__init__()
        self.norm_attn = RMSNorm(cfg.width)
        self.attn = CausalSelfAttention(cfg)
        self.norm_mlp = RMSNorm(cfg.width)
        self.mlp = SwiGLU(cfg.width)

    def forward(self, hidden: torch.Tensor) -> torch.Tensor:
        hidden = hidden + self.attn(self.norm_attn(hidden))
        hidden = hidden + self.mlp(self.norm_mlp(hidden))
        return hidden


class RMSNorm(nn.Module):
    def __init__(self, width: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.eps = eps
        self.gain = nn.Parameter(torch.ones(width))

    def forward(self, hidden: torch.Tensor) -> torch.Tensor:
        # Mean of squares over the feature axis of one token, then rescale.
        mean_square = hidden.pow(2).mean(dim=-1, keepdim=True)
        return hidden * torch.rsqrt(mean_square + self.eps) * self.gain


class CausalSelfAttention(nn.Module):
    def __init__(self, cfg: Config) -> None:
        super().__init__()
        if cfg.width % cfg.heads != 0:
            raise ValueError("width must be divisible by heads")
        self.heads = cfg.heads
        self.head_dim = cfg.width // cfg.heads
        self.rope_base = cfg.rope_base
        # One matrix builds Q, K, and V. No bias: the norm's gain covers shift.
        self.qkv = nn.Linear(cfg.width, 3 * cfg.width, bias=False)
        self.out = nn.Linear(cfg.width, cfg.width, bias=False)

    def forward(self, hidden: torch.Tensor) -> torch.Tensor:
        batch, time, width = hidden.shape
        query, key, value = self._split_heads(self.qkv(hidden), batch, time)
        query, key = apply_rope(query, key, self.rope_base)
        scores = query @ key.transpose(-2, -1)
        scores = scores / math.sqrt(self.head_dim)
        scores = scores.masked_fill(~causal_mask(time, hidden.device), float("-inf"))
        weights = scores.softmax(dim=-1)
        mixed = weights @ value
        mixed = mixed.transpose(1, 2).contiguous().view(batch, time, width)
        return self.out(mixed)

    def _split_heads(self, qkv: torch.Tensor, batch: int, time: int) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        qkv = qkv.view(batch, time, 3, self.heads, self.head_dim)
        query, key, value = qkv.unbind(dim=2)
        # (batch, time, heads, head_dim) -> (batch, heads, time, head_dim)
        return query.transpose(1, 2), key.transpose(1, 2), value.transpose(1, 2)


def causal_mask(time: int, device: torch.device) -> torch.Tensor:
    """True where the key index is at or before the query index."""
    index = torch.arange(time, device=device)
    return index[:, None] >= index[None, :]


def apply_rope(
    query: torch.Tensor,
    key: torch.Tensor,
    base: float,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Rotate each (even, odd) pair of channels by a position-dependent angle.

    query and key have shape (batch, heads, time, head_dim).
    """
    head_dim = query.shape[-1]
    positions = torch.arange(query.shape[-2], device=query.device, dtype=torch.float32)
    pair = torch.arange(0, head_dim, 2, device=query.device, dtype=torch.float32) / head_dim
    angles = torch.outer(positions, base ** (-pair))
    cos = torch.cat((angles.cos(), angles.cos()), dim=-1)
    sin = torch.cat((angles.sin(), angles.sin()), dim=-1)
    cos = cos[None, None, :, :]
    sin = sin[None, None, :, :]
    return _rotate(query, cos, sin), _rotate(key, cos, sin)


def _rotate(states: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor) -> torch.Tensor:
    half = states.shape[-1] // 2
    first, second = states[..., :half], states[..., half:]
    # (x1, x2) -> (-x2, x1), then x * cos + that * sin. This is the 2D rotation.
    twisted = torch.cat((-second, first), dim=-1)
    return states * cos + twisted * sin


class SwiGLU(nn.Module):
    def __init__(self, width: int) -> None:
        super().__init__()
        # Hidden width 8/3 of the model, rounded up to a multiple of 64.
        # That matches the parameter count of a plain 4x feed-forward.
        hidden = 64 * math.ceil((8 * width / 3) / 64)
        self.gate_up = nn.Linear(width, 2 * hidden, bias=False)
        self.down = nn.Linear(hidden, width, bias=False)

    def forward(self, hidden: torch.Tensor) -> torch.Tensor:
        gate, up = self.gate_up(hidden).chunk(2, dim=-1)
        return self.down(F.silu(gate) * up)


if __name__ == "__main__":
    main()
