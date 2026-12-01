# Runs the workflow's own commands in a copy of the files Git would include.
# Usage: ruby simulate-ci.rb <repo> <empty dir> <node version>
# Skips `corepack enable pnpm`, which would change this computer's pnpm command.
require "yaml"; require "fileutils"
repo, dest, node = ARGV
files = IO.popen(["git", "-C", repo, "ls-files", "-coz", "--exclude-standard"], &:read).split("\0")
files.each { |f| t = File.join(dest, f); FileUtils.mkdir_p(File.dirname(t)); FileUtils.cp(File.join(repo, f), t) }
job = YAML.load_file(File.join(dest, ".github/workflows/ci.yml"))["jobs"]["m0"]
fill = ->(s) { s.gsub("${{ matrix.node }}", node) }
env = job["env"].transform_values { |v| fill.(v) }
dir = File.join(dest, job["defaults"]["run"]["working-directory"])
job["steps"].select { |s| s["run"] }.each do |s|
  cmd = fill.(s["run"])
  (puts "SKIP #{cmd}"; next) if cmd.start_with?("corepack enable")
  ok = system(env, "bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", cmd, chdir: dir, out: [File.join(dest, "ci.log"), "a"], err: [:child, :out])
  puts "#{ok ? "PASS" : "FAIL"} #{cmd}"
  exit 1 unless ok
end
