"""Opens HWPX files with python-hwpx (Apache-2.0), another implementation, and checks their text.

Used by check/crosscheck.mts. It reads a JSON list of {file, has, hasNot} from standard input and prints one JSON
object per file: whether python-hwpx opened it, the problems its validator found, and the texts that were
missing or still there.
"""

import json
import sys


def main():
    try:
        from hwpx import HwpxDocument
    except ImportError:
        print(json.dumps({"skip": "python-hwpx is not installed (pip install python-hwpx)"}))
        return 0
    for case in json.load(sys.stdin):
        out = {"file": case["file"]}
        try:
            doc = HwpxDocument.open(case["path"])
            text = doc.text.plain()
            report = doc.validate()
            out["issues"] = [str(issue) for issue in getattr(report, "issues", ())]
            out["missing"] = [t for t in case["has"] if t not in text]
            out["left"] = [t for t in case["hasNot"] if t and t in text]
        except Exception as error:  # noqa: BLE001 - every failure is reported, not raised
            out["error"] = f"{type(error).__name__}: {error}"
        print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
