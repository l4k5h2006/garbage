#!/bin/bash
cd "$(dirname "$0")"

source ~/.nvm/nvm.sh
source venv/bin/activate

npm start &
sleep 3
chromium-browser http://localhost:3000

wait
