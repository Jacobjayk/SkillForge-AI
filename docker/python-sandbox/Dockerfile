# syntax=docker/dockerfile:1.7
# Hardened Python execution sandbox image for SkillForge AI.
# Executed with: --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user 65532:65532

FROM python:3.11-slim AS builder
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

COPY requirements.txt /tmp/requirements.txt
RUN pip install --prefix=/install -r /tmp/requirements.txt

FROM python:3.11-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    TMPDIR=/tmp

# Install only the pre-built pinned packages, then remove package installers
# from the runtime image to minimize attack surface.
COPY --from=builder /install /usr/local
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd -g 65532 sandbox \
  && useradd -u 65532 -g 65532 -M -s /usr/sbin/nologin sandbox \
  && rm -rf /usr/local/lib/python3.11/site-packages/pip* \
            /usr/local/lib/python3.11/site-packages/setuptools* \
            /usr/local/lib/python3.11/site-packages/wheel* \
            /root/.cache

WORKDIR /workspace
USER 65532:65532
CMD ["python", "-I"]
