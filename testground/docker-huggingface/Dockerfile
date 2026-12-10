FROM python:3.11-alpine@sha256:25976e9d34a0fab1f278cae931f34c8303d97bf0c0d7f85b6b4dcf641d7702a4

ARG DEPSILO_URL
ENV HF_ENDPOINT=${DEPSILO_URL}/huggingface

RUN apk add --no-cache git
RUN pip install --no-cache-dir huggingface_hub

# Use a tiny published model so the E2E completes in seconds.
# prajjwal1/bert-tiny is ~17 MB — same protocol surface as a 50 GB model,
# vastly smaller download. If this model becomes unavailable, swap to
# any public model under ~50 MB.
RUN hf download prajjwal1/bert-tiny --local-dir /tmp/m \
    && test -f /tmp/m/config.json \
    && python -c "import json; cfg = json.load(open('/tmp/m/config.json')); \
                  assert cfg.get('hidden_size') == 128, cfg; print('config.json OK')"

# A client whose token Hugging Face would refuse still gets a public model:
# Depsilo answers without the token first and sends it only to an Upstream
# trusted with credentials (huggingface.co), only when that public attempt
# cannot serve the request.
RUN HF_TOKEN=hf_invalid000000 hf download prajjwal1/bert-tiny --local-dir /tmp/m-token \
    && cmp /tmp/m/config.json /tmp/m-token/config.json \
    && echo "public model with an unusable HF_TOKEN OK"

CMD ["echo", "depsilo huggingface E2E passed"]
