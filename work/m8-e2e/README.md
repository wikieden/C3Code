# M8 test repository

`fixture/` is the template of the made-up repository M8's real runs use (M8-PLAN.md section 2).
Each run copies it into its own folder, commits it, and then changes README.md without committing,
so the run can check that C3Code leaves the user's branch and uncommitted changes alone.

`runs/` holds each run's folder and record. It is ignored by Git: records hold local paths and
the agents' raw messages.
