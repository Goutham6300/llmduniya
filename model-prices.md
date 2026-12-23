# LLMDuniya model prices

Every model has its **own input USD** and **own output USD** per 1 million tokens. Those two rates are never mixed into one.

Customer debit (chat and coding agent):

```
INR = ((input tokens / 1,000,000) × input_usd
     + (output tokens / 1,000,000) × output_usd)
     × 96 × 1.30
```

- `input_usd` / `output_usd` = provider list (USD per 1M tokens)
- `96` = USD → INR
- `1.30` = 30% markup

INR per 1M = USD × **124.8**. Do not type rupees into the admin USD fields.

Speech is **₹1 per session**, not in this table.

---

## OpenAI

| Model | Slug | Upstream | Input USD / 1M | Output USD / 1M | Input INR / 1M | Output INR / 1M | 1k in + 500 out |
|---|---|---|---:|---:|---:|---:|---:|
| GPT-6 Astra | `gpt-6-astra` | `gpt-6-astra` | 10.00 | 50.00 | ₹1,248 | ₹6,240 | ₹4.37 |
| GPT-6.1 Sol | `gpt-6.1-sol` | `gpt-6.1-sol` | 2.00 | 10.00 | ₹249.60 | ₹1,248 | ₹0.87 |
| GPT-6 Luna | `gpt-6-luna` | `gpt-6-luna` | 0.10 | 0.50 | ₹12.48 | ₹62.40 | ₹0.04 |
| GPT-4o | `gpt-4o` | `gpt-4o` | 2.50 | 10.00 | ₹312 | ₹1,248 | ₹0.94 |
| GPT-4o Mini | `gpt-4o-mini` | `gpt-4o-mini` | 0.15 | 0.60 | ₹18.72 | ₹74.88 | ₹0.06 |

## Anthropic

| Model | Slug | Upstream | Input USD / 1M | Output USD / 1M | Input INR / 1M | Output INR / 1M | 1k in + 500 out |
|---|---|---|---:|---:|---:|---:|---:|
| Claude Sonnet 5.5 | `claude-sonnet-5.5` | `claude-sonnet-5-5` | 2.00 | 10.00 | ₹249.60 | ₹1,248 | ₹0.87 |
| Claude Haiku 5.5 | `claude-haiku-5.5` | `claude-haiku-5-5` | 0.10 | 0.50 | ₹12.48 | ₹62.40 | ₹0.04 |
| Claude Opus 5.5 | `claude-opus-5.5` | `claude-opus-5-5` | 4.00 | 20.00 | ₹499.20 | ₹2,496 | ₹1.75 |

Haiku is capped at 100,000 input tokens so the cheap rate stays valid.

## DeepSeek

| Model | Slug | Upstream | Input USD / 1M | Output USD / 1M | Input INR / 1M | Output INR / 1M | 1k in + 500 out |
|---|---|---|---:|---:|---:|---:|---:|
| DeepSeek V4 Pro | `deepseek-v4-pro` | `deepseek-v4-pro` | 1.32 | 3.96 | ₹164.74 | ₹494.21 | ₹0.41 |
| DeepSeek Flash | `deepseek-flash` | `deepseek-flash` | 0.30 | 1.20 | ₹37.44 | ₹149.76 | ₹0.11 |

Catalog stores **peak** USD. Customer price is not dropped to off-peak.

## Grok (xAI)

| Model | Slug | Upstream | Input USD / 1M | Output USD / 1M | Input INR / 1M | Output INR / 1M | 1k in + 500 out |
|---|---|---|---:|---:|---:|---:|---:|
| Grok 4.7 | `grok-4.7` | `grok-4.7` | 2.00 | 6.00 | ₹249.60 | ₹748.80 | ₹0.62 |
| Grok 4.3 | `grok-4.3` | `grok-4.3` | 1.25 | 2.50 | ₹156 | ₹312 | ₹0.31 |
| Grok Build | `grok-build` | `grok-build-0.1` | 1.00 | 2.00 | ₹124.80 | ₹249.60 | ₹0.25 |

These are the **short-context** list rates (prompt under ~200k). App context caps stay at or under 200k.

## Gemini

| Model | Slug | Upstream | Input USD / 1M | Output USD / 1M | Input INR / 1M | Output INR / 1M | 1k in + 500 out |
|---|---|---|---:|---:|---:|---:|---:|
| Gemini 3.8 Flash | `gemini-3.8-flash` | `gemini-3.8-flash` | 0.75 | 3.75 | ₹93.60 | ₹468 | ₹0.33 |
| Gemini 3.5 Flash-Lite | `gemini-3.5-flash-lite` | `gemini-3.5-flash-lite` | 0.30 | 2.50 | ₹37.44 | ₹312 | ₹0.19 |
| Gemini 3.1 Pro | `gemini-3.1-pro` | `gemini-3.1-pro-preview` | 2.00 | 12.00 | ₹249.60 | ₹1,497.60 | ₹1.00 |

Gemini 3.8 Flash USD is the list through 31 Dec 2026 ($0.75 / $3.75).

---

## Worked example

Grok 4.7, 2,000 input tokens and 800 output tokens:

```
USD  = (2000/1e6)×2.00 + (800/1e6)×6.00 = 0.004 + 0.0048 = 0.0088
INR  = 0.0088 × 96 × 1.30 = ₹1.10
```

Change USD in **Admin → Models**. The same formula applies on the next request.
