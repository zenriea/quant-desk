FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 QD_DATA_DIR=/data QD_LLM_PRIMARY_ONLY=1 QD_DSL_ONLY=1 QD_SANDBOX_MODE=disabled QD_BIND_HOST=0.0.0.0
RUN apt-get update && apt-get install -y --no-install-recommends util-linux rclone ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt requirements-lock.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY quantdesk ./quantdesk
COPY web ./web
RUN useradd --system --uid 10001 --home /app app && mkdir -p /data /spool && chown app /data /spool
USER app
EXPOSE 8000
CMD ["python", "-m", "quantdesk.run_all"]
