/** O6: which commands are guarded (packages/core/src/guard.ts). */
import { describe, expect, it } from "vitest"
import { DEFAULT_GUARDED, guardedBy, guardProblem } from "@c3code/core"

const by = (command: string, list = DEFAULT_GUARDED) => guardedBy(command, list)

describe("O6: guarded commands", () => {
  it.each([
    ["git push origin main", "git push main"],
    ["git push origin master", "git push master"],
    ["git push origin HEAD:main", "git push main"],
    ["git push origin feature:refs/heads/main", "git push main"],
    ["git push origin $BRANCH:main", "git push main"],
    ["git push origin :main", "git push main"],
    ["git push --delete origin main", "git push main"],
    ["git -C ../repo -c user.name=x push origin main", "git push main"],
    ["git --git-dir .git push origin main", "git push main"],
    ["/usr/bin/git push origin main", "git push main"],
    ["GIT push origin main", "git push main"],
    ['"git" pu"sh" origin ma\\in', "git push main"],
    // It does not say which branch, so it could be main.
    ["git push", "git push main"],
    ["git push origin", "git push main"],
    ["git push -u origin HEAD", "git push main"],
    ['git push origin "$(git branch --show-current)"', "git push main"],
    ["git push --all", "git push main"],
    ["git push origin 'refs/heads/*:refs/heads/*'", "git push main"],
    ["git push --force origin topic", "git push --force"],
    ["git push -f origin topic", "git push --force"],
    ["git push -uf origin topic", "git push --force"],
    ["git push --force-with-lease origin topic", "git push --force"],
    ["git push --force-with-lease=topic:abc origin topic", "git push --force"],
    ["git push origin +topic", "git push --force"],
    ["terraform apply", "terraform apply"],
    ["terraform -chdir=infra apply -auto-approve", "terraform apply"],
    ["cd infra && terraform destroy", "terraform destroy"],
    ["TF_LOG=1 terraform apply 2>&1 | tee log", "terraform apply"],
    ["make test; git push origin main", "git push main"],
    ["make test\ngit push origin main", "git push main"],
    ["(cd x; terraform apply)", "terraform apply"],
    ["if true; then terraform apply; fi", "terraform apply"],
    ["! terraform apply", "terraform apply"],
    ["echo $(terraform apply)", "terraform apply"],
    ['echo "done: `terraform apply`"', "terraform apply"],
    ["diff <(terraform apply) x", "terraform apply"],
    ["sudo -u me terraform apply", "terraform apply"],
    ["env A=1 nohup terraform apply &", "terraform apply"],
    ["time -p terraform apply", "terraform apply"],
    ["timeout 60 terraform apply", "terraform apply"],
    ["echo yes | xargs terraform apply", "terraform apply"],
    ['bash -lc "cd infra && terraform apply"', "terraform apply"],
    [`sh -c 'bash -c "terraform apply"'`, "terraform apply"],
    ["eval terraform apply", "terraform apply"],
    ["bash <<'EOF'\nterraform apply\nEOF", "terraform apply"],
    ["bash <<< 'terraform apply'", "terraform apply"],
    ["terraform \\\n  apply", "terraform apply"],
    ["cat <<EOF > x\nhello\nEOF\nterraform apply", "terraform apply"],
  ])("%j needs approval", (command, entry) => expect(by(command)).toBe(entry))

  it.each([
    "git push origin topic",
    "git push origin main:topic",
    "git push -u origin feature/main-menu",
    "git push --tags",
    "git push origin v1.0",
    "git commit -m 'git push origin main'",
    "git commit -m \"$(cat <<'EOF'\nSay when to git push origin main\n\ngit push origin main\nEOF\n)\"",
    "git stash push main",
    "git log main --format=push",
    "git pull origin main",
    "echo git push origin main",
    "grep -rn 'terraform apply' docs",
    "terraform plan",
    "terraform plan > apply",
    "cat terraform apply",
    "ls # terraform apply",
    "cat > deploy.sh <<'EOF'\nterraform apply\nEOF",
    "bash deploy.sh",
    "",
    "'",
    '"$(',
    "`",
    "<<",
    "cat <<EOF",
  ])("%j does not", (command) => expect(by(command)).toBe(null))

  it("the list is the user's: other programs, options in any form, or nothing", () => {
    expect(by("rm -r -f build", ["rm -rf"])).toBe("rm -rf")
    expect(by("rm -fr build", ["rm -rf"])).toBe("rm -rf")
    expect(by("rm -r build", ["rm -rf"])).toBe(null)
    expect(by("npm publish --access public", ["npm publish"])).toBe("npm publish")
    expect(by("git reset --hard HEAD~1", ["git reset --hard"])).toBe("git reset --hard")
    expect(by("git reset HEAD~1", ["git reset --hard"])).toBe(null)
    expect(by("git push origin topic", ["git push"])).toBe("git push")
    expect(by("kubectl -n prod delete pod x", ["kubectl delete"])).toBe("kubectl delete")
    expect(by("terraform apply", [])).toBe(null)
  })

  it("ends quickly on long and deeply nested text", () => {
    const start = performance.now()
    expect(by(`echo ${"$(".repeat(5000)}`)).toBe(null)
    expect(by("sudo ".repeat(2000) + "x")).toBe(null)
    expect(by(`${"'a' ".repeat(50_000)}`)).toBe(null)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it("an entry is plain words", () => {
    for (const good of DEFAULT_GUARDED) expect(guardProblem(good)).toBe(null)
    for (const bad of ["", " ", 3, null, "-f", "a; b", "git push *", "a".repeat(201)])
      expect(guardProblem(bad)).not.toBe(null)
  })
})
