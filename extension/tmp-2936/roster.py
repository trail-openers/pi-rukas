import subprocess, pathlib, sys

files = sorted(
    p.name for p in pathlib.Path("smoke-tests").glob("test-*.ts")
    if "forge" in p.name
    or "glab" in p.name
    or "round-cap" in p.name
    or "lens-residuals" in p.name
    or "handoff" in p.name
)
print(" ".join(files))
print(len(files), "files")
