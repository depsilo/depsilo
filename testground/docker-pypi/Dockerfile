# Real pip, uv, Poetry, Pipenv and PDM clients against Depsilo's PyPI route,
# each configured the way Quick Start shows it. uv, Poetry, Pipenv and PDM are
# installed through Depsilo themselves. Every step runs with no route to any
# other host (see lib.sh), every install starts from an empty client cache,
# and the lockfiles are checked to name Depsilo.
FROM python:3.11-slim@sha256:db3ff2e1800a8581e2c48a27c3995339d47bdf046da21c7627accd3d51053a93

ARG DEPSILO_URL
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_NO_PROGRESS=1 \
    POETRY_VIRTUALENVS_IN_PROJECT=true \
    PIPENV_VENV_IN_PROJECT=1 \
    PIPENV_NOSPIN=1 \
    PDM_CHECK_UPDATE=false

COPY lib.sh /fixture/lib.sh

# pip with the index URL and, for plain HTTP, the trusted host.
RUN . /fixture/lib.sh \
    && pip install --index-url "${INDEX}" --trusted-host "${depsilo_host}" requests \
    && python -c "import requests; print('pip:', 'requests', requests.__version__, 'OK')"

# The other clients, at pinned versions, through Depsilo.
RUN . /fixture/lib.sh \
    && pip install --index-url "${INDEX}" --trusted-host "${depsilo_host}" \
      uv==0.13.10 poetry==2.5.2 pipenv==2026.12.1 pdm==2.29.7 \
    && echo "installed $(uv --version), $(poetry --version), pipenv $(pipenv --version | cut -d' ' -f3) and PDM $(pdm --version | cut -d' ' -f3) through Depsilo OK"

# uv pip with Quick Start's environment form.
RUN . /fixture/lib.sh && mkdir -p /test/uv-pip && cd /test/uv-pip \
    && uv venv --quiet \
    && UV_DEFAULT_INDEX="${INDEX}" UV_CACHE_DIR="$(fresh_cache)" uv pip install --quiet requests \
    && .venv/bin/python -c "import requests; print('uv pip install:', 'requests', requests.__version__, 'OK')"

# A uv project with Quick Start's [[tool.uv.index]] block: uv.lock must name
# Depsilo as the registry and no public file URL, and a frozen sync into a new
# environment from an empty cache installs from it.
RUN . /fixture/lib.sh && mkdir -p /test/uv-project && cd /test/uv-project \
    && printf '[project]\nname = "fixture"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = []\n\n[[tool.uv.index]]\nname = "depsilo"\nurl = "%s"\ndefault = true\n' \
      "${INDEX}" > pyproject.toml \
    && UV_CACHE_DIR="$(fresh_cache)" uv add --quiet requests \
    && if ! grep -qF "registry = \"${INDEX}\"" uv.lock; then \
      echo 'FAILED: uv.lock does not name Depsilo as the registry'; cat uv.lock; exit 1; fi \
    && if grep -qE 'files\.pythonhosted\.org|pypi\.org/simple' uv.lock; then \
      echo 'FAILED: uv.lock records a public PyPI URL'; exit 1; fi \
    && rm -rf .venv \
    && UV_CACHE_DIR="$(fresh_cache)" uv sync --quiet --frozen \
    && .venv/bin/python -c "import requests; print('uv lock and uv sync --frozen:', 'requests', requests.__version__, 'OK')"

# A Poetry project with Quick Start's source command: poetry.lock must take
# every package from that source, and an install into a new environment from
# an empty cache uses it.
RUN . /fixture/lib.sh && mkdir -p /test/poetry && cd /test/poetry \
    && printf '[project]\nname = "fixture"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = []\n\n[tool.poetry]\npackage-mode = false\n' \
      > pyproject.toml \
    && poetry source add --priority=primary depsilo "${INDEX}" \
    && POETRY_CACHE_DIR="$(fresh_cache)" poetry add --no-interaction --quiet requests \
    && packages="$(grep -c '^\[\[package\]\]' poetry.lock)" \
    && sources="$(grep -c '^reference = "depsilo"' poetry.lock)" \
    && if [ "${packages}" -eq 0 ] || [ "${packages}" != "${sources}" ]; then \
      echo "FAILED: ${sources} of ${packages} locked packages come from the depsilo source"; cat poetry.lock; exit 1; fi \
    && rm -rf .venv \
    && POETRY_CACHE_DIR="$(fresh_cache)" poetry install --no-interaction --quiet \
    && .venv/bin/python -c "import requests; print('poetry add and poetry install:', 'requests', requests.__version__, 'OK')"

# A Pipenv project with Quick Start's Pipfile source: Pipfile.lock must name
# Depsilo as its only source, and pipenv sync installs from it into a new
# environment.
RUN . /fixture/lib.sh && mkdir -p /test/pipenv && cd /test/pipenv \
    && printf '[[source]]\nname = "depsilo"\nurl = "%s"\nverify_ssl = false\n\n[packages]\nrequests = "*"\n' \
      "${INDEX}" > Pipfile \
    && PIPENV_CACHE_DIR="$(fresh_cache)" pipenv lock \
    && if ! python -c "import json,sys; s=json.load(open('Pipfile.lock'))['_meta']['sources']; sys.exit(not (len(s)==1 and s[0]['url']==sys.argv[1]))" "${INDEX}"; then \
      echo 'FAILED: Pipfile.lock does not name Depsilo as its only source'; cat Pipfile.lock; exit 1; fi \
    && PIPENV_CACHE_DIR="$(fresh_cache)" pipenv sync \
    && .venv/bin/python -c "import requests; print('pipenv lock and pipenv sync:', 'requests', requests.__version__, 'OK')"

# A PDM project with Quick Start's two commands (PDM, like pip, skips an http
# index unless verify_ssl is off for it): pdm add locks and installs, and
# pdm sync installs the lockfile into a new environment.
RUN . /fixture/lib.sh && mkdir -p /test/pdm && cd /test/pdm \
    && pdm config pypi.url "${INDEX}" \
    && pdm config pypi.verify_ssl false \
    && printf '[project]\nname = "fixture"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = []\n\n[tool.pdm]\ndistribution = false\n' \
      > pyproject.toml \
    && PDM_CACHE_DIR="$(fresh_cache)" pdm add --no-self requests \
    && rm -rf .venv \
    && PDM_CACHE_DIR="$(fresh_cache)" pdm sync --no-self \
    && .venv/bin/python -c "import requests; print('pdm add and pdm sync:', 'requests', requests.__version__, 'OK')"
