# M8 test repository

`fixture/` is the template of the made-up repository the real runs of M8 and O8 use (M8-PLAN.md
section 2, O8-PLAN.md).
Each run copies it into its own folder, commits it, and then changes README.md without committing,
so the run can check that C3Code leaves the user's branch and uncommitted changes alone.

`runs/` holds each run's folder and record. It is ignored by Git: records hold local paths and
the agents' raw messages. A terminal run also keeps each terminal's text there. Runs with
`--stand-in` use simulated agents; their folders can be deleted.
