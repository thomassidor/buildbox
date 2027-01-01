#!/usr/bin/env bash
# Looks for private words in what is about to be public. README.md's "Changing buildbox from there" has an example.
#   leak-check.sh <clone or worktree>  what is committed there: every file with its name, the branch's name, and the
#                                      commits that aren't on origin's default branch (author, message, what they add)
#   leak-check.sh <folder>             every file in an ordinary folder
#   leak-check.sh -                    a text from stdin, such as a pull request's
# The words are in `leak-words` in the settings folder (BOX_CONFIG, or else the folder this repo is a submodule
# of): an extended regular expression a line, upper and lower case alike. One with ! before it is public on
# purpose: it's cut out of a line before the rest of the line is searched. Lines that start with # are comments.
#
# Exit 0: nothing found. 1: something was. 2: it couldn't look, which never counts as clean.
set -uo pipefail
export LC_ALL=C   # every byte counts, also in a file that isn't UTF-8
cant() { echo "leak check: $*" >&2; exit 2; }

what="${1:-}"
[ $# = 1 ] && [ -n "$what" ] || cant "usage: leak-check.sh <clone, worktree or folder> | -"
settings="${BOX_CONFIG:-$(git -C "$(dirname "$0")" rev-parse --show-superproject-working-tree 2>/dev/null)}"
[ -n "$settings" ] || cant "no settings folder: set BOX_CONFIG to the one with leak-words"
list="$settings/leak-words"
[ -f "$list" ] || cant "there is no $list with the words to look for"

words="" public=""
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%"${line##*[![:space:]]}"}"   # also the \r of a file written on Windows
  case "$line" in
    ""|"#"*|"!") ;;
    "!"*) public+="${public:+|}${line#!}" ;;
    *) words+="${words:+|}$line" ;;
  esac
done < "$list"
[ -n "$words" ] || cant "$list has no words"

# The expressions are tried first: a mistake in one must not pass for a search that finds nothing.
d=$'\x01' tab=$'\x02'   # around an expression, and between a text and where it stands: in no one's words
drop="${public:+s$d$public$d${d}gI}"
grep -qiE -e "$words" </dev/null 2>/dev/null; [ $? = 1 ] || cant "$list has a word that isn't a regular expression"
sed -E "$drop" </dev/null 2>/dev/null || cant "$list has a ! line that isn't a regular expression"
[ -z "$public" ] || ! grep -qiE -e "$public" <<< $'\x03' || cant "$list has a ! line that fits any text, so nothing would be found"

T="$(mktemp -d)" || cant "no temporary folder"
trap 'rm -rf "$T"' EXIT
lines="$T/lines" names="$T/names" tree=""
: > "$lines"; : > "$names"
# put <where>: the text from stdin goes in `lines`, each line as <text><tab><where>.
put() { tr -d "$tab" | sed "s$d\$$d$tab$1$d" >> "$lines"; }

if [ "$what" = - ]; then put "the text"
else
  [ -d "$what" ] || cant "$what isn't a folder"
  what="$(cd "$what" && pwd -P)" || cant "$1 can't be opened"
  tree="$what"
  if [ "$(git -C "$what" rev-parse --show-toplevel 2>/dev/null)" = "$what" ]; then
    tree="$T/tree"; mkdir "$tree"
    { GIT_INDEX_FILE="$T/index" git -C "$what" read-tree HEAD && GIT_INDEX_FILE="$T/index" git -C "$what" checkout-index -a --prefix="$tree/"; } ||
      cant "what is committed in $what can't be read"
    [ -z "$(git -C "$what" status --porcelain)" ] || echo "(not looked at: changes in $what that aren't committed)"
    git -C "$what" branch --show-current | put "the branch's name"
    new=(HEAD)
    for base in origin/HEAD origin/main origin/master; do
      git -C "$what" rev-parse -q --verify "$base^{commit}" >/dev/null && { new+=("^$base"); break; }
    done
    # A word that a later commit takes out again is still there for everyone in the earlier one.
    git -C "$what" log -p -m --first-parent --no-color --no-ext-diff --no-textconv --format="$tab%h%nby %an <%ae>, %cn <%ce>%n%B" "${new[@]}" > "$T/log" ||
      cant "the commits of $what can't be read"
    awk -v t="$tab" '
      substr($0, 1, 1) == t { commit = "commit " substr($0, 2); added = 0; next }
      /^diff --git / { added = 1; next }
      { gsub(t, "") }
      !added { print $0 t commit }
      added && /^\+/ { print substr($0, 2) t commit ", what it adds" }' "$T/log" >> "$lines" || cant "awk failed"
  fi
  (cd "$tree" && find . -name .git -prune -o ! -type d -printf '%P\n') > "$names" || cant "the files of $what can't be listed"
  sed "s$d\$$d${tab}a file's name$d" "$names" >> "$lines"
  # grep ends in 1 when there are no lines at all, and in 2 when it couldn't read something.
  (cd "$tree" && grep -rnIZ --exclude-dir=.git '' .) > "$T/text"; [ $? -le 1 ] || cant "not every file of $what can be read"
  tr -d "$tab" < "$T/text" | sed -E "s$d^\./([^\x00]*)\x00([0-9]+):(.*)\$$d\3$tab\1:\2$d" >> "$lines"
  (cd "$tree" && find . -name .git -prune -o -type f -size +0 -exec grep -LI '' {} +) | sed "s$d^\./$d(not looked inside: $d; s$d\$$d)$d"
fi

# The word has to begin in the text, before the tab: a line's number or a commit's hash is nobody's secret.
hits="$(sed -E "$drop" "$lines" | grep -aiE -e "^[^$tab]*($words)")"; [ $? -le 1 ] || cant "the search failed"
secrets="$(grep -E '(^|/)(\.env(\.[^/]*)?|[^/]*\.(env|key|pem))$' "$names" | grep -vE '\.(example|sample|template)$')"

status=0
if [ -n "$hits" ]; then
  echo "== private words, in lines shown without what is public:"
  sed -E "s$d^(.*)$tab(.*)\$$d\2: \1$d" <<< "$hits" | cut -c1-400; status=1
fi
if [ -n "$secrets" ]; then echo "== files that shouldn't be public:"; echo "$secrets"; status=1; fi
[ "$status" = 1 ] || echo "leak check: clean"
exit "$status"
