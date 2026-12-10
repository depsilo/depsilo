# Sourced by every step of the PyPI fixture.
#
# A client whose index setting did not take effect would install from PyPI
# without any error. So every step runs with the proxy variables naming a
# closed port and NO_PROXY naming only Depsilo: any request that does not go
# to Depsilo fails, and the step with it. pip, uv, Poetry, Pipenv and PDM all
# read these variables.

depsilo_host="${DEPSILO_URL#*://}"
depsilo_host="${depsilo_host%%/*}"
depsilo_host="${depsilo_host%%:*}"

export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9
export http_proxy=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9
export NO_PROXY="${depsilo_host}" no_proxy="${depsilo_host}"

INDEX="${DEPSILO_URL}/pypi/simple/"

# A fresh, empty cache directory for one client run.
fresh_cache() {
    mktemp -d /tmp/client-cache.XXXXXX
}
