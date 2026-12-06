# Sourced by build-local-stack.sh. Sets BUILD_ENV, the only variables the
# frontend build (`env -i`) inherits: nothing from the developer's shell
# (tokens, API keys) may reach the bundle.
BUILD_ENV=(PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}")
case "$(uname -s)" in
  MINGW*|MSYS*)
    # Node, npm and Next need the Windows session variables to start; pass
    # only those that are set. Git Bash upper-cases some names (PROGRAMFILES),
    # so both spellings are listed.
    for _name in SYSTEMROOT SystemRoot WINDIR APPDATA LOCALAPPDATA USERPROFILE TEMP TMP \
      COMSPEC PATHEXT ProgramFiles PROGRAMFILES ProgramData PROGRAMDATA HOMEDRIVE HOMEPATH; do
      [ -z "${!_name+x}" ] || BUILD_ENV+=("$_name=${!_name}")
    done
    unset _name ;;
esac
