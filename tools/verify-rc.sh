#!/usr/bin/env bash
# Promotion and stable tags must contain exactly the files of a published candidate.
set -euo pipefail

tag=${1:?Expected a release candidate tag}
sha=$(git rev-parse "refs/tags/$tag^{commit}")
if [[ $(git rev-parse "$sha^{tree}") != "$(git rev-parse 'HEAD^{tree}')" ]]; then
  echo "Release contents differ from $tag. Validate a new candidate before publishing." >&2
  exit 1
fi
gh release view "$tag" --json isDraft,isPrerelease | jq -e '.isDraft == false and .isPrerelease'
gh run list --workflow release-publish.yml --event push --commit "$sha" --limit 100 --json headBranch,conclusion,databaseId \
  | jq -e --arg tag "$tag" 'map(select(.headBranch == $tag)) | max_by(.databaseId).conclusion == "success"'
