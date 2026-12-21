# Test files

`sample.hwpx` is the test file of the plugin. It is not part of the plugin package.

It was made by `check/make_fixture.py` with python-hwpx 7.3.2 (https://github.com/airmang/python-hwpx),
starting from the blank document that python-hwpx ships (`hwpx/data/Skeleton.hwpx`). python-hwpx and its
blank document are under the Apache License 2.0, Copyright 2025-2026 airmang. The license and the NOTICE
file of python-hwpx are next to this file: `LICENSE-python-hwpx.txt` and `NOTICE-python-hwpx.txt`.
The script added the text, the table, the footnote, the second section and a small picture it draws itself.

To make the file again:

```bash
pip install python-hwpx==7.3.2
python3 check/make_fixture.py
```

The same version of python-hwpx makes the same bytes.

Do not put real documents here. To check the plugin on real documents, see `check/corpus.mts`.
