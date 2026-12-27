"""Stage 6B section 5: character normalization with offset mapping. The original string is
never discarded or edited in place -- normalize_with_offsets() returns the normalized text PLUS
a mapping from every normalized-text character index back to the corresponding original-text
character index, so a downstream fill-in-the-blank generator can always recover the exact
original substring for any span computed on the normalized text.
"""
import re

REPLACEMENTS = [
    ('‘', "'"), ('’', "'"), ('‚', "'"), ('′', "'"),
    ('“', '"'), ('”', '"'), ('„', '"'), ('″', '"'),
    ('–', '-'), ('—', '-'), ('‒', '-'), ('―', '-'),
    (' ', ' '), (' ', ' '), (' ', ' '), (' ', ' '),
]
HTML_ENTITY_RE = re.compile(r'&(amp|lt|gt|quot|apos|#39|#x27|nbsp);')
HTML_ENTITY_MAP = {'amp': '&', 'lt': '<', 'gt': '>', 'quot': '"', 'apos': "'",
                    '#39': "'", '#x27': "'", 'nbsp': ' '}
CONTROL_CHAR_RE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f﻿�]')


def normalize_with_offsets(text):
    """Returns (normalized_text, offset_map) where offset_map[i] is the original-text char
    index that normalized_text[i] corresponds to (best-effort for multi-char replacements:
    the whole replacement span maps back to the start of the original span)."""
    out_chars, offset_map = [], []
    i = 0
    n = len(text)
    while i < n:
        m = HTML_ENTITY_RE.match(text, i)
        if m:
            replacement = HTML_ENTITY_MAP[m.group(1)]
            for ch in replacement:
                out_chars.append(ch)
                offset_map.append(i)
            i = m.end()
            continue
        ch = text[i]
        if CONTROL_CHAR_RE.match(ch):
            i += 1
            continue
        replaced = False
        for src, dst in REPLACEMENTS:
            if text.startswith(src, i):
                out_chars.append(dst)
                offset_map.append(i)
                i += len(src)
                replaced = True
                break
        if replaced:
            continue
        out_chars.append(ch)
        offset_map.append(i)
        i += 1

    # collapse runs of whitespace to a single space, keeping offset_map aligned
    norm_chars, norm_offsets = [], []
    prev_was_space = False
    for ch, off in zip(out_chars, offset_map):
        is_space = ch.isspace()
        if is_space and prev_was_space:
            continue
        norm_chars.append(' ' if is_space else ch)
        norm_offsets.append(off)
        prev_was_space = is_space
    while norm_chars and norm_chars[0] == ' ':
        norm_chars.pop(0); norm_offsets.pop(0)
    while norm_chars and norm_chars[-1] == ' ':
        norm_chars.pop(); norm_offsets.pop()

    normalized = ''.join(norm_chars)
    return normalized, norm_offsets


def verify_roundtrip(original, normalized, offset_map, sample_spans):
    """For each (norm_start, norm_end) span, check offset_map lets us find a original-text
    slice that, after normalization, still contains the requested normalized substring --
    used by validate.py to confirm fill-in-the-blank spans can recover the right original text."""
    results = []
    for ns, ne in sample_spans:
        if ne > len(offset_map):
            results.append(False)
            continue
        orig_start = offset_map[ns] if ns < len(offset_map) else len(original)
        orig_end = (offset_map[ne - 1] + 1) if ne - 1 < len(offset_map) else len(original)
        orig_slice = original[orig_start:orig_end]
        renorm, _ = normalize_with_offsets(orig_slice)
        results.append(renorm == normalized[ns:ne])
    return results


if __name__ == '__main__':
    tests = [
        "He said, “I’m not sure—really.”",
        "Café &amp; bar – open 24/7.",
        "Weird\x00control\x1fchars   and nbsp.",
    ]
    for t in tests:
        norm, offs = normalize_with_offsets(t)
        print(repr(t))
        print(' ->', repr(norm))
        print(' offsets ok:', verify_roundtrip(t, norm, offs, [(0, len(norm))]))
