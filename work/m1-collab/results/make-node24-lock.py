"""Builds M1's Node 24 lockfile offline: M1's lockfile with the Node entry from M0's audited Node 24 lockfile."""
import pathlib, re
root = pathlib.Path(__file__).resolve().parents[2]
def entry(text, version):
    found = re.findall(r"\n  node@runtime:%s:\n(?: {4}.*\n)+" % re.escape(version), text)
    assert len(found) == 1, (version, len(found))
    return found[0]
m1 = (root / "m1-collab/project/pnpm-lock.yaml").read_text()
m0 = (root / "m0-spike/project/ci/pnpm-lock.node24.yaml").read_text()
out = m1.replace(entry(m1, "26.13.1"), entry(m0, "24.22.3")).replace("runtime:26.13.1", "runtime:24.22.3")
assert "26.13.1" not in out
(root / "m1-collab/project/ci/pnpm-lock.node24.yaml").write_text(out)
print("written")
