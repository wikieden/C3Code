"""Lists package changes between two lockfiles. Usage: list-lock.py <before> <after> <new file> <existing file>"""
import pathlib, re, sys
def keys(path):
    body = pathlib.Path(path).read_text().split("\npackages:\n")[-1].split("\nsnapshots:\n")[0]
    found = {}
    for block in re.split(r"\n(?=  \S)", body):
        m = re.match(r"\s*'?([^'\n]+?)'?:\n", block)
        if m:
            found[m.group(1)] = block.strip()
    return found
before, after = keys(sys.argv[1]), keys(sys.argv[2])
new = sorted(set(after) - set(before))
print("removed:", sorted(set(before) - set(after)))
print("changed entries:", [k for k in before if k in after and before[k] != after[k]])
print("runtime entries:", [k for k in after if "@runtime:" in k])
print("platform packages:", [k for k in after if k.startswith("@anthropic-ai/claude-agent-sdk-")])
existing = sorted(k for k in before if "@runtime:" not in k)
new = [k for k in new if "@runtime:" not in k]
print("new:", len(new), "| existing:", len(existing))
pathlib.Path(sys.argv[3]).write_text("\n".join(new) + "\n")
pathlib.Path(sys.argv[4]).write_text("\n".join(existing) + "\n")
