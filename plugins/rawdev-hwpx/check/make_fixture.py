"""Makes the test file fixtures/sample.hwpx with python-hwpx (Apache-2.0).

It starts from the blank document that python-hwpx ships (Skeleton.hwpx, part of python-hwpx under
Apache-2.0) and adds paragraphs with several character formats, a table with merged cells, a picture, a
footnote and a second section, then writes the line layout (linesegarray) that Hangul keeps, so that the
tests see paragraphs the way Hangul saves them. Run it from the plugin folder:

    pip install python-hwpx==7.3.2
    python3 check/make_fixture.py

The picture is a small PNG made here. The text is made up for the tests.
"""

import datetime
import os
import struct
import sys
import zlib

from hwpx import HwpxDocument
from hwpx.layout.line_cache import write_line_caches

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "fixtures", "sample.hwpx")


def png(width, height, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    doc = HwpxDocument.new(seed=7, now=datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc))
    title = doc.add_paragraph("HWPX 시험 문서")
    title.runs[-1].size = 16
    title.runs[-1].bold = True
    mixed = doc.add_paragraph("첫 문단입니다. ")
    mixed.add_run("굵은 글자").bold = True
    mixed.add_run(" 그리고 기울임").italic = True
    mixed.add_run(" 빨간색").color = "#FF0000"
    doc.add_paragraph("특수 문자 & < > \" ' 도 들어갑니다.")
    doc.add_paragraph("탭\t다음과 줄\n바꿈이 있는 문단")
    table = doc.add_table(3, 3)
    for row in range(3):
        for col in range(3):
            table.cell(row, col).text = f"칸 {row}-{col}"
    table.merge_cells(0, 0, 0, 1)
    table.merge_cells(1, 2, 2, 2)
    doc.add_picture(png(16, 12, (40, 120, 200)), "png", width_mm=20, height_mm=15)
    noted = doc.add_paragraph("각주가 달린 문단입니다.")
    noted.add_footnote("각주의 글입니다.")
    doc.add_paragraph("마지막 문단입니다.")
    second = doc.add_section()
    doc.add_paragraph("둘째 구역의 첫 문단입니다.", section=second)
    doc.add_paragraph("Second section, English text, 2025.", section=second)
    report = write_line_caches(doc)
    doc.parts.clear_document_metadata(timestamp="2026-01-01T00:00:00Z")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    doc.save(OUT)
    print(f"wrote {os.path.normpath(OUT)}; line layout written for {report.written} paragraphs, skipped {report.skipped}")


if __name__ == "__main__":
    sys.exit(main())
