FROM python:3.12-slim

WORKDIR /app/ml

COPY src/backend/ml/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY src/backend/ml ./

# Ensure trained Isolation Forest model exists
RUN python train_model.py

EXPOSE 5001

CMD ["sh", "-c", "uvicorn fraud_detector:app --host 0.0.0.0 --port ${PORT:-5001}"]
