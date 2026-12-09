import subprocess, pathlib

files = sorted(
    "smoke-tests/" + p.name
    for p in pathlib.Path("smoke-tests").glob("test-*.ts")
    if "forge" in p.name
    or "glab" in p.name
    or "residuals" in p.name
    or "handoff" in p.name
)
r = subprocess.run(
    ["bash", "smoke-tests/lib/verify-loop.sh", *files],
    capture_output=True,
    text=True,
    timeout=1500,
)
out = r.stdout + r.stderr
for line in out.splitlines():
    if line.startswith(("FAILED", "TOTAL", "TIME")) and ("fail" in line or line.startswith(("FAILED", "TOTAL"))):
        print(line)
