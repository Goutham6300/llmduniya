#!/usr/bin/env python3
"""LLMDuniya pricing analysis deck. Rates as of 30 Oct 2026."""

import os
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn
from lxml import etree

W, H = Inches(13.333), Inches(7.5)
INK = RGBColor(0x14, 0x14, 0x16)
MUTED = RGBColor(0x5C, 0x5A, 0x56)
ACCENT = RGBColor(0x2F, 0x3D, 0x8F)
PAPER = RGBColor(0xF6, 0xF4, 0xEF)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
LINE = RGBColor(0xE3, 0xDF, 0xD6)
CARD = RGBColor(0xFF, 0xFF, 0xFF)
SOFT = RGBColor(0xEE, 0xEB, 0xE3)
WARN = RGBColor(0x8A, 0x3E, 0x12)
OK = RGBColor(0x1F, 0x5C, 0x3A)

prs = Presentation()
prs.slide_width = W
prs.slide_height = H
prs.core_properties.title = "LLMDuniya pricing analysis"
prs.core_properties.subject = "Provider cost, customer price, and what to burden"
BLANK = prs.slide_layouts[6]


def set_run(run, text, size, bold=False, color=INK, font="Calibri"):
    run.text = text
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    run.font.name = font


def add_text(slide, l, t, w, h, text, size=16, bold=False, color=INK, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP):
    box = slide.shapes.add_textbox(Inches(l), Inches(t), Inches(w), Inches(h))
    tf = box.text_frame
    tf.word_wrap = True
    tf.auto_size = None
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    try:
        tf._txBody.bodyPr.set("anchor", {MSO_ANCHOR.TOP: "t", MSO_ANCHOR.MIDDLE: "ctr", MSO_ANCHOR.BOTTOM: "b"}[anchor])
    except Exception:
        pass
    p = tf.paragraphs[0]
    p.alignment = align
    p.space_after = Pt(0)
    set_run(p.add_run(), text, size, bold, color)
    return box


def add_para(tf, text, size=15, bold=False, color=INK, space_before=0, space_after=6, level=0):
    p = tf.paragraphs[0] if not tf.paragraphs[0].text and len(tf.paragraphs) == 1 else tf.add_paragraph()
    if tf.paragraphs[0].text == "" and len(tf.paragraphs) == 1 and p is tf.paragraphs[0]:
        pass
    p.alignment = PP_ALIGN.LEFT
    p.level = level
    p.space_before = Pt(space_before)
    p.space_after = Pt(space_after)
    set_run(p.add_run(), text, size, bold, color)
    return p


def rect(slide, l, t, w, h, fill):
    sh = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(l), Inches(t), Inches(w), Inches(h))
    sh.fill.solid()
    sh.fill.fore_color.rgb = fill
    sh.line.fill.background()
    return sh


def bg(slide):
    rect(slide, 0, 0, 13.333, 7.5, PAPER)
    rect(slide, 0, 0, 0.12, 7.5, ACCENT)


def footer(slide, n, total):
    add_text(slide, 0.45, 7.12, 9, 0.28, "LLMDuniya  ·  prices checked 30 Oct 2026  ·  ₹96 per dollar in the app", 11, color=MUTED)
    add_text(slide, 11.2, 7.12, 1.7, 0.28, f"{n}  /  {total}", 11, color=MUTED, align=PP_ALIGN.RIGHT)


def kicker(slide, text):
    add_text(slide, 0.48, 0.28, 12, 0.28, text.upper(), 12, True, ACCENT)


def title(slide, text, top=0.52):
    add_text(slide, 0.48, top, 12.3, 0.55, text, 28, True)


def bullets(slide, l, t, w, h, lines, size=15, color=INK):
    box = slide.shapes.add_textbox(Inches(l), Inches(t), Inches(w), Inches(h))
    tf = box.text_frame
    tf.word_wrap = True
    first = True
    for line in lines:
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        p.alignment = PP_ALIGN.LEFT
        p.space_after = Pt(8)
        p.level = 0
        set_run(p.add_run(), line, size, False, color)
    return box


def card(slide, l, t, w, h, label, value, note):
    rect(slide, l, t, w, h, WHITE)
    add_text(slide, l + 0.16, t + 0.12, w - 0.3, 0.26, label, 12, False, MUTED)
    add_text(slide, l + 0.16, t + 0.38, w - 0.3, 0.42, value, 20, True)
    add_text(slide, l + 0.16, t + 0.86, w - 0.3, 0.4, note, 12, False, MUTED)


def shade_cell(cell, color):
    tc = cell._tc
    tcPr = tc.get_or_add_tcPr()
    solid = etree.SubElement(tcPr, qn("a:solidFill"))
    srgb = etree.SubElement(solid, qn("a:srgbClr"))
    srgb.set("val", f"{color[0]:02X}{color[1]:02X}{color[2]:02X}")


def style_cell(cell, text, size=11, bold=False, color=INK, fill=None, align=PP_ALIGN.RIGHT):
    cell.text = ""
    tf = cell.text_frame
    tf.word_wrap = True
    tf.margin_left = Inches(0.06)
    tf.margin_right = Inches(0.06)
    tf.margin_top = Inches(0.04)
    tf.margin_bottom = Inches(0.04)
    p = tf.paragraphs[0]
    p.alignment = align
    set_run(p.add_run(), text, size, bold, color)
    if fill:
        shade_cell(cell, fill)


def set_table_widths(table, widths):
    for i, w in enumerate(widths):
        table.columns[i].width = Inches(w)


TOTAL = 16


def new():
    s = prs.slides.add_slide(BLANK)
    bg(s)
    return s


# ---------- 1 Title ----------
s = new()
add_text(s, 0.55, 1.7, 12, 0.3, "PRICING ANALYSIS", 14, True, ACCENT)
add_text(s, 0.55, 2.1, 12, 1.3, "What we pay, what we should\ncharge, and what cost to carry", 36, True)
add_text(s, 0.55, 4.15, 10, 0.8, "Ten models, AssemblyAI speech, and the 30% markup already in the wallet.", 18, color=MUTED)
add_text(s, 0.55, 6.4, 10, 0.4, "30 October 2026   ·   USD converted at ₹96, the rate in server.js", 14, color=MUTED)
footer(s, 1, TOTAL)

# ---------- 2 How money moves ----------
s = new()
kicker(s, "How a reply is priced")
title(s, "The wallet already uses one formula")
add_text(s, 0.48, 1.25, 12.2, 0.7, "Customer rupees  =  (input tokens × input USD  +  output tokens × output USD)  ÷  1,000,000  ×  96  ×  1.30", 16, True)
cards = [
    (0.48, "We pay the provider", "USD list price", "Standard rate. No cache, no batch. DeepSeek at the peak rate."),
    (4.55, "Rupee conversion", "× ₹96", "Hard-coded. If the dollar costs more than ₹96, this margin shrinks."),
    (8.62, "What the user pays", "× 1.30", "30% on top of the rupee cost. Speech is not in this formula."),
]
for left, label, value, note in cards:
    rect(s, left, 2.25, 3.85, 2.15, WHITE)
    add_text(s, left + 0.2, 2.4, 3.45, 0.3, label, 13, False, MUTED)
    add_text(s, left + 0.2, 2.75, 3.45, 0.5, value, 26, True)
    add_text(s, left + 0.2, 3.4, 3.45, 0.8, note, 13, color=MUTED)
bullets(s, 0.48, 4.65, 12.2, 2.2, [
    "Input and output are separate. A long answer costs more than a long question.",
    "The number stored on each model is USD per 1 million tokens. Do not type rupees into that field.",
    "A Razorpay top-up credits the full amount. The payment fee comes out of what we receive, so part of the 30% pays that fee.",
    ".edu accounts spend credits with the same formula. Credits given for free are a cost we eat.",
], 15)
footer(s, 2, TOTAL)

# ---------- 3 What to burden ----------
s = new()
kicker(s, "Costs we should carry")
title(s, "Price against the rate we can actually be billed")
rows = [
    ("Provider token rate", "Burden the public standard price, not the cached or batch price. The app does not send cache or batch requests."),
    ("DeepSeek clock", "Burden the peak rate. Indian weekday afternoons fall inside DeepSeek peak. Nights and weekends are half price, which is extra margin, not a discount to give away."),
    ("Haiku over 100k tokens", "Burden five times the short rate if a prompt crosses 100,000 tokens. The app still charges the short rate, so those chats lose money."),
    ("Dollar rate", "Burden ₹96 today. Review it monthly. At ₹110 to the dollar the 30% markup falls to about 13% before the payment fee."),
    ("Speech session", "Burden the whole open socket, up to 3 minutes. The token we mint closes the session at 180 seconds. Silence still counts."),
    ("Payment fee", "Plan for about 2% plus GST on each top-up, taken from money received. Confirm the live Razorpay plan. Do not add it again on top of 1.30."),
]
for i, (h, b) in enumerate(rows):
    top = 1.25 + i * 0.9
    rect(s, 0.48, top, 12.35, 0.82, WHITE)
    add_text(s, 0.68, top + 0.08, 3.3, 0.64, h, 14, True)
    add_text(s, 4.05, top + 0.08, 8.5, 0.66, b, 13, color=MUTED)
footer(s, 3, TOTAL)

# ---------- 4 Master table ----------
s = new()
kicker(s, "All ten models")
title(s, "Price to enter, cost to carry, charge today")
add_text(s, 0.48, 1.15, 12, 0.35, "Per 1 million tokens. Charge is what the wallet debits now. These USD figures are already the right numbers to keep.", 13, color=MUTED)

headers = ["Model", "Put this USD in / out", "We pay ₹ in / out", "We charge ₹ in / out", "1k in + 500 out"]
data = [
    ["GPT-6 Astra", "$10 / $50", "960 / 4,800", "1,248 / 6,240", "pay 3.36 · charge 4.37"],
    ["GPT-6.1 Sol", "$2 / $10", "192 / 960", "249.60 / 1,248", "pay 0.67 · charge 0.87"],
    ["GPT-6 Luna", "$0.10 / $0.50", "9.60 / 48", "12.48 / 62.40", "pay 0.03 · charge 0.04"],
    ["GPT-4o", "$2.50 / $10", "240 / 960", "312 / 1,248", "pay 0.72 · charge 0.94"],
    ["GPT-4o Mini", "$0.15 / $0.60", "14.40 / 57.60", "18.72 / 74.88", "pay 0.04 · charge 0.06"],
    ["Claude Sonnet 5.5", "$2 / $10", "192 / 960", "249.60 / 1,248", "pay 0.67 · charge 0.87"],
    ["Claude Haiku 5.5", "$0.10 / $0.50", "9.60 / 48", "12.48 / 62.40", "pay 0.03 · charge 0.04"],
    ["Claude Opus 5.5", "$4 / $20", "384 / 1,920", "499.20 / 2,496", "pay 1.34 · charge 1.75"],
    ["DeepSeek V4 Pro", "$1.32 / $3.96", "126.72 / 380.16", "164.74 / 494.21", "pay 0.32 · charge 0.41"],
    ["DeepSeek Flash", "$0.30 / $1.20", "28.80 / 115.20", "37.44 / 149.76", "pay 0.09 · charge 0.11"],
]
table_shape = s.shapes.add_table(1 + len(data), 5, Inches(0.4), Inches(1.55), Inches(12.5), Inches(5.15))
table = table_shape.table
set_table_widths(table, [2.5, 2.3, 2.4, 2.6, 2.7])
for j, h in enumerate(headers):
    style_cell(table.cell(0, j), h, 11, True, WHITE, (0x2F, 0x3D, 0x8F), PP_ALIGN.LEFT if j == 0 else PP_ALIGN.RIGHT)
for i, row in enumerate(data):
    fill = (0xFF, 0xFF, 0xFF) if i % 2 == 0 else (0xF3, 0xF0, 0xE8)
    for j, val in enumerate(row):
        style_cell(table.cell(i + 1, j), val, 11, j == 0, INK, fill, PP_ALIGN.LEFT if j == 0 else PP_ALIGN.RIGHT)
footer(s, 4, TOTAL)

# ---------- model slides ----------
models = [
    {
        "name": "GPT-6 Astra",
        "kicker": "OpenAI  ·  flagship",
        "upstream": "gpt-6-astra",
        "context": "App cap 128,000 tokens. OpenAI’s higher price starts only above 272,000, so we stay on the short rate.",
        "usd": "$10 in   ·   $50 out",
        "pay": "₹960 in   ·   ₹4,800 out",
        "charge": "₹1,248 in   ·   ₹6,240 out",
        "put": "Keep $10 and $50",
        "example": "1,000 in + 500 out: we pay ₹3.36, we charge ₹4.37, margin ₹1.01.",
        "burden": "Burden the short-context list price. Cached input is $1, but we do not use caching, so do not price as if we did.",
        "suggest": "Leave the price. This is the premium product. A normal reply is a few rupees; a long essay is where the bill sits, because output is five times input.",
    },
    {
        "name": "GPT-6.1 Sol",
        "kicker": "OpenAI  ·  mid tier",
        "upstream": "gpt-6.1-sol",
        "context": "App cap 128,000. Long-context list price is $4 / $15 and does not apply under this cap.",
        "usd": "$2 in   ·   $10 out",
        "pay": "₹192 in   ·   ₹960 out",
        "charge": "₹249.60 in   ·   ₹1,248 out",
        "put": "Keep $2 and $10",
        "example": "1,000 in + 500 out: we pay ₹0.67, we charge ₹0.87, margin ₹0.20.",
        "burden": "Burden $2 / $10. Same shape as Claude Sonnet 5.5, so the two can sit side by side at one price.",
        "suggest": "Leave the price. Use this as the default “good” model. Do not discount it to chase Luna; the gap is already about ten times.",
    },
    {
        "name": "GPT-6 Luna",
        "kicker": "OpenAI  ·  cheap default",
        "upstream": "gpt-6-luna",
        "context": "App cap 128,000. Long-context list price is $0.20 / $0.75 and does not apply.",
        "usd": "$0.10 in   ·   $0.50 out",
        "pay": "₹9.60 in   ·   ₹48 out",
        "charge": "₹12.48 in   ·   ₹62.40 out",
        "put": "Keep $0.10 and $0.50",
        "example": "1,000 in + 500 out: we pay ₹0.03, we charge ₹0.04, margin about ₹0.01.",
        "burden": "Burden $0.10 / $0.50. OpenAI names Luna as the replacement for GPT-4o and GPT-4o Mini after 14 Jan 2027.",
        "suggest": "Leave the price. Margin per reply is tiny, so this model only pays if volume is high. Do not add a second markup on top.",
    },
    {
        "name": "GPT-4o",
        "kicker": "OpenAI  ·  retiring",
        "upstream": "gpt-4o",
        "context": "128,000 context. List price matches what we store. OpenAI removes this model from the API on 14 January 2027.",
        "usd": "$2.50 in   ·   $10 out",
        "pay": "₹240 in   ·   ₹960 out",
        "charge": "₹312 in   ·   ₹1,248 out",
        "put": "Keep $2.50 and $10 until shutdown",
        "example": "1,000 in + 500 out: we pay ₹0.72, we charge ₹0.94, margin ₹0.22.",
        "burden": "Burden $2.50 / $10 while the model still answers. After shutdown, stop selling it. Do not point the button at Luna and keep this price.",
        "suggest": "Price is fair against the list. Tell users it goes away in January and that Luna is the cheap replacement, at about one twenty-fifth of this output price.",
    },
    {
        "name": "GPT-4o Mini",
        "kicker": "OpenAI  ·  retiring",
        "upstream": "gpt-4o-mini",
        "context": "128,000 context. Removed from the API on 14 January 2027. Also the fallback if a DeepSeek call fails.",
        "usd": "$0.15 in   ·   $0.60 out",
        "pay": "₹14.40 in   ·   ₹57.60 out",
        "charge": "₹18.72 in   ·   ₹74.88 out",
        "put": "Keep $0.15 and $0.60",
        "example": "1,000 in + 500 out: we pay ₹0.04, we charge ₹0.06, margin ₹0.01.",
        "burden": "Burden $0.15 / $0.60. When DeepSeek fails, the app switches to this model and charges this price, which matches what OpenAI then bills.",
        "suggest": "Leave the price. It is only a little above Luna. After January, retire the button rather than quietly serving Luna at Mini’s price.",
    },
    {
        "name": "Claude Sonnet 5.5",
        "kicker": "Anthropic  ·  balanced",
        "upstream": "claude-sonnet-5.5",
        "context": "App cap 200,000. List price is a flat $2 / $10. No long-prompt jump on this model.",
        "usd": "$2 in   ·   $10 out",
        "pay": "₹192 in   ·   ₹960 out",
        "charge": "₹249.60 in   ·   ₹1,248 out",
        "put": "Keep $2 and $10",
        "example": "1,000 in + 500 out: we pay ₹0.67, we charge ₹0.87, margin ₹0.20.",
        "burden": "Burden $2 / $10. Cache reads are $0.10, but we do not cache, so the full input price is the cost to carry.",
        "suggest": "Leave the price. Same rupee as GPT-6.1 Sol. That is a clean pair: one OpenAI, one Anthropic, one price.",
    },
    {
        "name": "Claude Haiku 5.5",
        "kicker": "Anthropic  ·  the one hole",
        "upstream": "claude-haiku-5.5",
        "context": "App allows 200,000 tokens. Anthropic’s cheap rate stops at 100,000.",
        "usd": "$0.10 in   ·   $0.50 out",
        "pay": "₹9.60 in   ·   ₹48 out",
        "charge": "₹12.48 in   ·   ₹62.40 out",
        "put": "Keep $0.10 and $0.50, and cap context at 100,000",
        "example": "Short chat, 1,000 in + 500 out: pay ₹0.03, charge ₹0.04. A 120,000-token prompt plus 2,000 out: we pay ₹6.24 and charge ₹1.62. Loss ₹4.62.",
        "burden": "Under 100,000 tokens, burden $0.10 / $0.50. Over that, Anthropic bills $0.50 / $2.50. We would still charge the cheap rate.",
        "suggest": "Do not raise the everyday price. Cap Haiku at 100,000 tokens so the cheap rate stays true. If a longer chat is required, move that chat to Sonnet.",
    },
    {
        "name": "Claude Opus 5.5",
        "kicker": "Anthropic  ·  top tier",
        "upstream": "claude-opus-5.5",
        "context": "App cap 200,000. List price is a flat $4 / $20.",
        "usd": "$4 in   ·   $20 out",
        "pay": "₹384 in   ·   ₹1,920 out",
        "charge": "₹499.20 in   ·   ₹2,496 out",
        "put": "Keep $4 and $20",
        "example": "1,000 in + 500 out: we pay ₹1.34, we charge ₹1.75, margin ₹0.40.",
        "burden": "Burden $4 / $20. Output is the expensive side: ₹2,496 per million tokens charged, ₹1,920 of that is cost.",
        "suggest": "Leave the price. It sits between Sol and Astra. Worth keeping as the Anthropic premium. A 30% markup on a ₹1.34 cost is enough; do not double it.",
    },
    {
        "name": "DeepSeek V4 Pro",
        "kicker": "DeepSeek  ·  peak rate",
        "upstream": "App still calls deepseek-reasoner. Current name is deepseek-v4-pro.",
        "context": "App cap 64,000. Official context is larger. Price below is the weekday peak rate.",
        "usd": "$1.32 in   ·   $3.96 out",
        "pay": "₹126.72 in   ·   ₹380.16 out",
        "charge": "₹164.74 in   ·   ₹494.21 out",
        "put": "Keep $1.32 and $3.96",
        "example": "1,000 in + 500 out at peak: pay ₹0.32, charge ₹0.41. The same reply off-peak costs us ₹0.16, so the margin is larger.",
        "burden": "Burden the peak rate. Peak in India is about 6:30–9:30am and 11:30am–3:30pm on weekdays. Other hours, including all weekend, are half.",
        "suggest": "Do not drop the customer price to the off-peak rate. Point the button at deepseek-v4-pro. The old name deepseek-reasoner was retired on 24 July 2026.",
    },
    {
        "name": "DeepSeek Flash",
        "kicker": "DeepSeek  ·  volume model",
        "upstream": "App still calls deepseek-chat. Current name is deepseek-flash.",
        "context": "App cap 64,000. Catalog stores the peak rate, which is the right one to carry.",
        "usd": "$0.30 in   ·   $1.20 out",
        "pay": "₹28.80 in   ·   ₹115.20 out",
        "charge": "₹37.44 in   ·   ₹149.76 out",
        "put": "Keep $0.30 and $1.20",
        "example": "1,000 in + 500 out at peak: pay ₹0.09, charge ₹0.11. Off-peak cost is ₹0.04.",
        "burden": "Burden $0.30 / $1.20. Off-peak list price is $0.15 / $0.60. Cache-hit input is a few tenths of a cent and we do not get it today.",
        "suggest": "Leave the price. This is the cheap DeepSeek. Fix the model name to deepseek-flash so a failure does not fall through to GPT-4o Mini.",
    },
]

for i, m in enumerate(models):
    s = new()
    kicker(s, m["kicker"])
    title(s, m["name"])
    add_text(s, 0.48, 1.15, 12.3, 0.55, m["upstream"] + "   ·   " + m["context"], 13, color=MUTED)
    stats = [
        (0.48, "Provider list", m["usd"]),
        (3.7, "We pay / 1M", m["pay"]),
        (6.92, "We charge / 1M", m["charge"]),
        (10.14, "Price to put", m["put"]),
    ]
    for left, label, value in stats:
        rect(s, left, 1.8, 3.05, 1.35, WHITE)
        add_text(s, left + 0.14, 1.9, 2.78, 0.24, label, 11, False, MUTED)
        add_text(s, left + 0.14, 2.18, 2.78, 0.8, value, 14, True)
    rect(s, 0.48, 3.35, 12.35, 0.7, SOFT)
    add_text(s, 0.66, 3.48, 12, 0.46, m["example"], 14, True)
    add_text(s, 0.48, 4.2, 1.5, 0.3, "Burden", 14, True, ACCENT)
    add_text(s, 2.05, 4.2, 10.7, 0.85, m["burden"], 15)
    add_text(s, 0.48, 5.2, 1.5, 0.3, "Do this", 14, True, OK)
    add_text(s, 2.05, 5.2, 10.7, 1.5, m["suggest"], 15)
    footer(s, 5 + i, TOTAL)

# ---------- speech ----------
s = new()
kicker(s, "AssemblyAI")
title(s, "Speech is a cost we currently give away")
add_text(s, 0.48, 1.2, 12.2, 0.6, "The socket opens with no model name, so AssemblyAI uses Universal-3.6 Pro at $0.45 per hour. The meter runs while the socket is open, including silence. Our token closes it after 180 seconds.", 15, color=MUTED)
speech_cards = [
    (0.48, "Now, 3.6 Pro", "$0.45 / hour", "We pay ₹43.20 / hour. A full 3 minutes costs ₹2.16. The user pays ₹0."),
    (4.55, "English stream", "$0.15 / hour", "We would pay ₹14.40 / hour. A full 3 minutes costs ₹0.72."),
    (8.62, "Charge to add", "₹1 or ₹3", "₹1 if we switch to the $0.15 stream. ₹3 if we stay on $0.45."),
]
for left, label, value, note in speech_cards:
    rect(s, left, 2.05, 3.85, 2.05, WHITE)
    add_text(s, left + 0.18, 2.18, 3.5, 0.26, label, 13, False, MUTED)
    add_text(s, left + 0.18, 2.48, 3.5, 0.45, value, 22, True)
    add_text(s, left + 0.18, 3.05, 3.5, 0.85, note, 13, color=MUTED)
bullets(s, 0.48, 4.35, 12.2, 2.5, [
    "Switch the socket to universal-streaming-english unless 3.6 Pro accuracy is required. That cuts the speech cost to one third.",
    "Debit the speech fee when the microphone stops, on top of the token charge for the answer. Do not hide it inside the model price.",
    "₹1 covers the 3-minute cap on the cheap stream (cost ₹0.72). ₹3 covers the same cap on Pro (cost ₹2.16).",
    "A 30-second turn on Pro costs us ₹0.36. The fee is sized for the cap, not the short turn, because a forgotten socket still bills.",
], 15)
footer(s, 15, TOTAL)

# ---------- actions ----------
s = new()
kicker(s, "What to change")
title(s, "Keep every model price. Fix three leaks.")
actions = [
    ("1", "Model USD rates", "Leave all ten where they are. They match the list prices we can be billed, with DeepSeek held at peak."),
    ("2", "Haiku context", "Cap Claude Haiku at 100,000 tokens. The price stays $0.10 / $0.50. Longer work goes to Sonnet."),
    ("3", "DeepSeek names", "Call deepseek-v4-pro and deepseek-flash. The old names were retired on 24 July 2026. A failure currently falls back to GPT-4o Mini."),
    ("4", "Speech fee", "Add ₹1 per voice message after switching to the $0.15 English stream. Use ₹3 only if we keep 3.6 Pro."),
    ("5", "Dollar check", "Keep ₹96 this month. If the dollar holds above ₹100, raise USD_TO_INR. At ₹110 the 30% is no longer enough."),
    ("6", "Retire in January", "GPT-4o and GPT-4o Mini leave the API on 14 January 2027. Remove them then. Do not relabel Luna with their prices."),
]
for i, (n, h, b) in enumerate(actions):
    col = i % 2
    row = i // 2
    left = 0.48 + col * 6.4
    top = 1.3 + row * 1.8
    rect(s, left, top, 6.15, 1.65, WHITE)
    add_text(s, left + 0.18, top + 0.14, 0.4, 0.35, n, 18, True, ACCENT)
    add_text(s, left + 0.6, top + 0.16, 5.3, 0.32, h, 16, True)
    add_text(s, left + 0.18, top + 0.62, 5.8, 0.85, b, 13, color=MUTED)
footer(s, 16, TOTAL)

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "LLMDuniya-pricing.pptx")
prs.save(out)
print(out, len(prs.slides))
