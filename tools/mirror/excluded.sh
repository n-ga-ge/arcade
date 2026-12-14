# The paths the public mirror leaves out, sourced by mirror.sh. Kept apart so
# that tools/site/steps/30-docs.py reads the same list: a page of the site
# must not link to a file of the repository that GitHub's copy does not have.
# Python regular expressions over repository-relative paths (rewrite.py
# matches them).
# What the mirror carries is source code only. Left out of every commit:
# - in both: notes for coding agents, and files that hold credentials by
#   convention (upstream's test certificates in the fork are not touched: a
#   private key the port adds is caught by the check's token patterns);
EXCLUDE_BOTH=('(^|/)(CLAUDE|AGENTS)\.md$' '(^|/)\.claude/' '(^|/)\.env(\.[^/]*)?$' '(^|/)\.netrc$' '(^|/)\.npmrc$')
# - arcade: all of its documentation (the overview README, docs/, the
#   components' READMEs: they describe the forge, the private repository and
#   the infrastructure), except docs/public/, which the site publishes anyway;
#   the mirror's README is tools/mirror/public/README.md. Also the workflow
#   kept here for the private repository, and key files;
MD_EXCEPT='docs/public/|tools/mirror/public/'
EXCLUDE_ARCADE=("(?i)^(?!$MD_EXCEPT).*\.(md|markdown)\$" '^docs/(?!public/)' '^tools/assets/private-repo/'
                '(?i)\.(pem|key|p12|pfx|keystore|jks)$')
# - the fork: its forge-only folder (a README pointing at the forge).
EXCLUDE_FORK=('^\.forgejo/')
