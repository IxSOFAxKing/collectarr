ARG BASE=python:3.13-slim
FROM ${BASE}
WORKDIR /srv
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 CONFIG_DIR=/config PORT=7272
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
EXPOSE 7272
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD ["python3", "-c", "import os,urllib.request as u;u.urlopen('http://127.0.0.1:'+os.environ['PORT']+'/api/health',timeout=4)"]
CMD ["python3", "-m", "app.main"]
