# Real pip, uv and Poetry clients against Depsilo's PyPI route, each
# configured the way the Portal shows it. uv and Poetry are installed through
# Depsilo themselves. Every install starts from an empty client cache, and the
# lockfiles are checked to name Depsilo: a client whose setting did not take
# effect would install from PyPI without any error.
FROM python:3.11-slim@sha256:db3ff2e1800a8581e2c48a27c3995339d47bdf046da21c7627accd3d51053a93

ARG DEPSILO_URL
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_NO_PROGRESS=1 \
    POETRY_VIRTUALENVS_IN_PROJECT=true

# pip with the index URL and, for plain HTTP, the trusted host.
RUN trusted_host="${DEPSILO_URL#*://}" \
    && trusted_host="${trusted_host%%:*}" \
    && pip install --index-url "${DEPSILO_URL}/pypi/simple/" --trusted-host "${trusted_host}" requests \
    && python -c "import requests; print('pip:', 'requests', requests.__version__, 'OK')"

# uv and Poetry, at pinned versions, through Depsilo.
RUN trusted_host="${DEPSILO_URL#*://}" \
    && trusted_host="${trusted_host%%:*}" \
    && pip install --index-url "${DEPSILO_URL}/pypi/simple/" --trusted-host "${trusted_host}" \
      uv==0.13.10 poetry==2.5.2 \
    && echo "installed $(uv --version) and $(poetry --version) through Depsilo OK"

# uv pip with the Portal's environment form.
RUN mkdir -p /test/uv-pip && cd /test/uv-pip \
    && uv venv --quiet \
    && UV_DEFAULT_INDEX="${DEPSILO_URL}/pypi/simple/" UV_CACHE_DIR="$(mktemp -d)" uv pip install --quiet requests \
    && .venv/bin/python -c "import requests; print('uv pip install:', 'requests', requests.__version__, 'OK')"

# A uv project with the Portal's [[tool.uv.index]] block: uv.lock must name
# Depsilo as the registry and no public file URL, and a frozen sync into a new
# environment from an empty cache installs from it.
RUN mkdir -p /test/uv-project && cd /test/uv-project \
    && printf '[project]\nname = "fixture"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = []\n\n[[tool.uv.index]]\nname = "depsilo"\nurl = "%s/pypi/simple/"\ndefault = true\n' \
      "${DEPSILO_URL}" > pyproject.toml \
    && UV_CACHE_DIR="$(mktemp -d)" uv add --quiet requests \
    && if ! grep -qF "registry = \"${DEPSILO_URL}/pypi/simple/\"" uv.lock; then \
      echo 'FAILED: uv.lock does not name Depsilo as the registry'; cat uv.lock; exit 1; fi \
    && if grep -qE 'files\.pythonhosted\.org|pypi\.org/simple' uv.lock; then \
      echo 'FAILED: uv.lock records a public PyPI URL'; exit 1; fi \
    && rm -rf .venv \
    && UV_CACHE_DIR="$(mktemp -d)" uv sync --quiet --frozen \
    && .venv/bin/python -c "import requests; print('uv lock and uv sync --frozen:', 'requests', requests.__version__, 'OK')"

# A Poetry project with the Portal's source command: poetry.lock must take
# every package from that source, and an install into a new environment from
# an empty cache uses it.
RUN mkdir -p /test/poetry && cd /test/poetry \
    && printf '[project]\nname = "fixture"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = []\n\n[tool.poetry]\npackage-mode = false\n' \
      > pyproject.toml \
    && poetry source add --priority=primary depsilo "${DEPSILO_URL}/pypi/simple/" \
    && POETRY_CACHE_DIR="$(mktemp -d)" poetry add --no-interaction --quiet requests \
    && packages="$(grep -c '^\[\[package\]\]' poetry.lock)" \
    && sources="$(grep -c '^reference = "depsilo"' poetry.lock)" \
    && if [ "${packages}" -eq 0 ] || [ "${packages}" != "${sources}" ]; then \
      echo "FAILED: ${sources} of ${packages} locked packages come from the depsilo source"; cat poetry.lock; exit 1; fi \
    && rm -rf .venv \
    && POETRY_CACHE_DIR="$(mktemp -d)" poetry install --no-interaction --quiet \
    && .venv/bin/python -c "import requests; print('poetry add and poetry install:', 'requests', requests.__version__, 'OK')"
