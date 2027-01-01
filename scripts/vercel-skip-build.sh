#!/bin/sh
# Vercel's "ignored build step" (vercel.json → ignoreCommand): exit 0 skips the
# deployment, exit 1 builds it.
#
# A production build renders ~1,600 pages against Supabase, and many merges only touch
# docs, workflows or the ingest — code that runs in GitHub Actions and is never part of
# the deployed site. Skip those. Anything unclear builds.
since="$VERCEL_GIT_PREVIOUS_SHA" # the last commit that deployed successfully

# First deployment, or a deliberate redeploy of the same commit (e.g. after an env var
# change): always build.
[ -n "$since" ] || exit 1
[ "$since" != "$(git rev-parse HEAD)" ] || exit 1

# Vercel clones shallow; if the commit isn't here, git fails and we build.
git diff --quiet "$since" HEAD -- . \
  ':(exclude)docs' \
  ':(exclude).github' \
  ':(exclude)src/ingest' \
  ':(exclude,glob)**/*.md' \
  ':(exclude,glob)**/*.test.ts' \
  ':(exclude,glob)**/*.test.tsx' \
  ':(exclude).env.example' || exit 1

echo "Only docs, workflows, ingest or tests changed since $since: nothing to deploy."
exit 0
