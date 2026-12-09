import pathlib

p = pathlib.Path("src/forge-read-back.ts")
s = p.read_text()

old = '''  return run(cmds.issueViewCmd(forge, number), (stdout) => {
    const o = row(stdout);
    if (o === undefined) return undefined;'''
assert s.count(old) == 1
new = '''  return run(cmds.issueViewCmd(forge, number), (stdout) => {
    // A CLI that answered nothing at all is a read that did not happen, not an issue
    // whose description is empty: reported as `undefined` (UNCONFIRMED), so a silent
    // or empty answer can never be read as a stored difference from the sent body.
    if (stdout.trim() === "") throw new Error("the issue view answered with no bytes");
    const o = row(stdout);
    if (o === undefined) return undefined;'''
s = s.replace(old, new)
p.write_text(s)
print("ok")
