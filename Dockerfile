FROM node:22-slim

# Python + OpenCV for the segmentation script
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv
COPY requirements.txt /app/requirements.txt
RUN /opt/venv/bin/pip install --no-cache-dir -r /app/requirements.txt

ENV PYTHON=/opt/venv/bin/python \
    DATA_DIR=/app/storage \
    NODE_ENV=production
WORKDIR /app
COPY . .
RUN mkdir -p /app/storage

EXPOSE 3000
CMD ["node", "server.js"]
