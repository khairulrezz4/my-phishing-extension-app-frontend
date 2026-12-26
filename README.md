# Random Forest Phishing Detection Browser Extension

> This repository holds the browser extension (frontend) only. Its counterpart is [my-phishing-extension-app-backend](https://github.com/khairulrezz4/my-phishing-extension-app-backend). Both were split from [Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension](https://github.com/khairulrezz4/Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension), which keeps the full history.

A Chrome browser extension that integrates machine learning-based phishing detection directly into a password manager. The system uses a Random Forest classifier to identify phishing URLs in real-time and alerts users with risk indicators.

**GitHub Repository:** [khairulrezz4/Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension](https://github.com/khairulrezz4/Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension)

> **Academic prototype. Do not store real passwords in it.** See [Security Limitations](#-security-limitations).

---

## 🎯 Project Overview

This project combines:
- **Machine Learning**: Random Forest classifier trained on 604K+ URLs (65% benign, 35% phishing)
- **Browser Extension**: React-based UI for password management with phishing alerts
- **Local Server**: Flask backend serving ML predictions with real-time threat assessment
- **Encryption**: AES-256-GCM for stored credentials, local to the browser

### Key Features
✅ Real-time phishing URL detection  
✅ Password vault with encryption  
✅ Risk indicator with color-coded warnings  
✅ Login form detection  
✅ Security event log  
✅ Phishing probability score  

---

## 📦 Large Files

These files are too large for git.

| File | Needed for | Location | Download |
|------|------------|----------|----------|
| **model.pkl** (~646MB) | Running the server | `ML/model.pkl` | [Release `model-v1`](https://github.com/khairulrezz4/Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension/releases/download/model-v1/model.pkl) |
| **tarun_tiwari_dataset_balanced.csv** | Retraining only | Project root | [Google Drive](https://drive.google.com/uc?id=1MC1LI2pQVxpDQwN8aiIi_r7VWnS0nV2b) |

`model.pkl` SHA-256: `15825c33bd49718e7e36f4ca0395e1d932f3d935d7362924b29de71af70c3d13`

Loading a pickle file can run arbitrary code. Verify the checksum before you start the server:

```bash
sha256sum ML/model.pkl                 # Linux, macOS, Git Bash
Get-FileHash ML\model.pkl             # PowerShell
```

---

## 🐳 Run With Docker (No Python Setup)

Each push to `main` publishes the backend image, with the model built in, to GitHub Container Registry. Each `v*` tag also attaches the built extension to a [GitHub release](../../releases).

```bash
docker run -d --name phishing-api -p 127.0.0.1:5000:5000 \
  ghcr.io/khairulrezz4/machine-learning-based-phishing-detection-on-a-browser-password-manager-extension/phishing-api:main
curl http://127.0.0.1:5000/health
```

Keep the `127.0.0.1:` prefix. Without it, the API is reachable from your whole network.

For the extension, download `rf-password-manager.zip` from the latest release, unzip it, and load the folder with "Load unpacked" (step 4 below).

---

## 🚀 Quick Start

### Prerequisites
- Python 3.10 to 3.13
- Node.js 20.19+ or 22.12+
- Google Chrome/Chromium browser
- Git

### 1. Clone Repository
```bash
git clone https://github.com/khairulrezz4/Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension.git
cd Machine-Learning-based-Phishing-Detection-On-A-Browser-Password-Manager-Extension
```

### 2. Download the Model
Download `model.pkl` to `ML/` and verify its checksum (see [Large Files](#-large-files)).

### 3. Setup ML Backend
```bash
cd ML
pip install -r requirements.txt
python server.py
# Server will start on http://localhost:5000
```

### 4. Setup Browser Extension
```bash
cd rf-password-manager
npm ci
npm run build
```

Then load in Chrome:
1. Open `chrome://extensions`
2. Enable "Developer mode" (toggle in top right)
3. Click "Load unpacked"
4. Select `rf-password-manager/dist` folder

---

## 📊 Project Structure

```
├── README.md                              # This file
├── PROJECT_MODEL_AND_DATASET.md          # Dataset documentation
├── TESTING_EXECUTION_GUIDE.md            # Testing instructions
│
├── ML/                                   # Machine Learning Pipeline
│   ├── server.py                         # Flask prediction server
│   ├── pipeline_phishing.py              # Training & evaluation pipeline
│   ├── model.pkl                         # Trained model (downloaded)
│   ├── Dockerfile                        # API container image
│   ├── model_config.json                 # Configuration & thresholds
│   ├── requirements.txt                  # Python dependencies
│   ├── metrics_report.txt                # Training metrics
│   └── best_params.json                  # Best hyperparameters
│
├── rf-password-manager/                  # React Browser Extension
│   ├── public/
│   │   ├── manifest.json                 # Chrome extension manifest
│   │   ├── background.js                 # Background script
│   │   ├── detectLogin.js                # Login detection
│   │   └── icon*.png                     # Extension icons
│   ├── src/
│   │   ├── App.jsx                       # Main app
│   │   ├── components/                   # UI components
│   │   └── utils/
│   │       ├── api.js                    # Server API client
│   │       ├── encryption.js            # AES-256-GCM encryption
│   │       ├── chrome.js                # Chrome API wrapper
│   │       ├── pinAuth.js               # PIN authentication
│   │       └── eventLogger.js           # Event logging
│   ├── package.json
│   └── vite.config.js
│
├── docs/                                 # Diagrams & documentation
│   ├── system_architecture.puml
│   └── activity_diagram.puml
│
├── extension-prototype-v0.1/             # Early prototype, not used
├── .github/                              # CI/CD pipeline
└── tarun_tiwari_dataset_balanced.csv     # Main dataset (downloaded)
```

---

## 🤖 Machine Learning Pipeline

### Model
- **Algorithm:** Random Forest classifier
- **Released model:** `model-v1`, 250 trees, maximum depth 35
- **Features:** 42 URL features (length and structure counts, entropy, keyword, brand, TLD and free-hosting flags)
- **Extractor:** `extract_url_features` in `ML/pipeline_phishing.py`, shared by training and server
- **Output:** `ML/model.pkl`

### Training
```bash
cd ML
python pipeline_phishing.py --n-iter 20 --cores 12 --cache-features
```

This will generate:
- `model.pkl` - Trained classifier
- `metrics_report.txt` - Performance metrics
- `feature_importance.png` - Feature visualization
- `roc_curve.png` - ROC curve
- `best_params.json` - Hyperparameters

### Configuration
Edit `ML/model_config.json`:
```json
{
  "phishing_threshold": 0.5,
  "feature_cache_dir": "feature_cache",
  "fast_extract": true
}
```

**Threshold Logic:**
- Probability **≥ 0.5** → **PHISHING** (unsafe) 🔴
- Probability **< 0.5** → **LEGITIMATE** (safe) 🟢

**Adjust threshold for different sensitivity:**
- `0.3` = More aggressive (catch more phishing, more false positives)
- `0.5` = Balanced (recommended)
- `0.7` = More lenient (fewer false positives, miss some phishing)

---

## 🔌 Extension API

### Server Endpoints

#### POST `/predict_url`
Predict if a single URL is phishing.

**Request:**
```json
{
  "url": "https://example.com"
}
```

**Response:**
```json
{
  "url": "https://example.com",
  "prediction": 0,
  "probability": 0.15,
  "phishing_label": "legitimate",
  "threshold": 0.5,
  "features": { ... },
  "feature_importance": { "url_length": 0.25, ... },
  "timestamp": "2026-02-04T10:30:00"
}
```

**Prediction Logic:**
- `probability >= threshold` (0.5) → `phishing_label: "phishing"`
- `probability < threshold` (0.5) → `phishing_label: "legitimate"`

#### POST `/predict_batch`
Predict multiple URLs in one request.

**Request:**
```json
{
  "urls": ["https://example.com", "https://google.com"]
}
```

**Response:**
```json
{
  "results": [
    { "url": "...", "prediction": 0, ... },
    { "url": "...", "prediction": 1, ... }
  ],
  "count": 2
}
```

#### GET `/health`
Check server and model status.

**Response:**
```json
{
  "status": "healthy",
  "model_type": "model",
  "model_loaded": true,
  "feature_count": 27,
  "phishing_threshold": 0.5,
  "model_bundle": "model.pkl",
  "has_scaler": true,
  "feature_names": [ "..." ],
  "cache_size": 150,
  "cache_hits": 150,
  "timestamp": "2026-02-04T10:30:00"
}
```

---

## 🛡️ Extension Features

### Password Vault
- AES-256-GCM, key derived from the PIN with PBKDF2-SHA256 (100,000 iterations)
- 4 to 6 character PIN
- Unlock session lasts 30 minutes
- Turning the manager off locks the vault

### Risk Assessment
- Checks the active tab and sites being saved
- 🟢 Safe (probability < threshold), 🔴 Phishing (probability ≥ threshold)

### Login Detection
- Detects password forms, including in iframes
- Fills saved credentials
- Logs the last 500 events in browser storage

---

### Requirements

Pinned versions are in [ML/requirements.txt](ML/requirements.txt) and [rf-password-manager/package.json](rf-password-manager/package.json).

---

## 🧪 Testing

### ML Tests
```bash
cd ML
python test_openphish.py          # Live OpenPhish feed (server must be running)
python test_openphish_sample.py   # Fixed sample of phishing URLs
```

These are manual checks against a running server, not automated tests.

### Extension Build Check
```bash
cd rf-password-manager
npm ci
npm run build
```

See [TESTING_EXECUTION_GUIDE.md](TESTING_EXECUTION_GUIDE.md) for detailed procedures.

---

## 📈 Performance

### Model Metrics
These scores are for the released `model.pkl` (`model-v1`) at threshold 0.5.

| Test URLs | Accuracy | Precision | Recall | False alarms |
|---|---|---|---|---|
| As written in the dataset (120,858 held-out URLs) | 94.8% | 94.1% | 91.0% | 3.1% |
| As the extension sends them (55,006 held-out URLs) | 79.9% | 87.1% | 49.9% | 4.0% |

F1-score is 0.925 and ROC-AUC is 0.986 for the first row.

**Known limit:** in real use the model finds about half of the phishing URLs. The browser always sends `/` after the host name, but phishing home pages in the dataset do not have it, so the model learned the missing `/` as a sign of phishing. With the `/`, recall on phishing home pages falls from 99.7% to 27.9%.

`ML/metrics_report.txt` describes an earlier model with 27 features and 200 trees, not the released one.

### Server Limits
- Batch: up to 100 URLs per request
- Cache: 1000 recent URLs, 30-minute TTL

---

## 🔐 Security Limitations

This is a prototype. Known weaknesses:

- **PIN protects little.** Its salted PBKDF2-SHA256 hash (100,000 iterations) is in `chrome.storage.local`. The lock after 5 wrong PINs works only in the popup. Anyone who copies the browser profile can still brute-force a 4 to 6 digit PIN.
- **Unlocked PIN is in memory.** During a session the PIN is in `chrome.storage.session` without encryption. It is not written to disk, but anyone who can read the browser's memory can recover it and decrypt the vault.
- **Some metadata is not encrypted.** Each entry keeps its favicon URL (which reveals the site), risk score and URL features in plain text. The event log keeps event types, times and risk scores, but no site names or URLs.
- **The API has no authentication.** Keep it bound to `127.0.0.1`.
- **Detection uses the URL only.** A "safe" result does not prove a site is safe.
- **Broad browser access.** The extension runs on every `http` and `https` page.

Use a unique test PIN and test credentials only.

---

## 📚 Documentation

- [PROJECT_MODEL_AND_DATASET.md](PROJECT_MODEL_AND_DATASET.md) - Dataset & model details
- [TESTING_EXECUTION_GUIDE.md](TESTING_EXECUTION_GUIDE.md) - Testing procedures

---

## 🚧 Troubleshooting

### Server won't start
```bash
# Verify model file exists
ls ML/model.pkl

# Check Python dependencies
pip install -r ML/requirements.txt

# Run from the ML folder so the model and config are found
cd ML && python server.py
```

### Extension not detecting predictions
1. Ensure `python ML/server.py` is running
2. Check browser console: F12 → Console tab
3. Verify `http://localhost:5000/health` is accessible

### Model prediction errors
1. Verify the `model.pkl` checksum
2. Check `ML/model_config.json` exists
3. See [Model Metrics](#model-metrics) for model info

---

## 👨‍💼 Author

**Khairul Rezza Bin Razmi**  
Email: khairul.razmi01@s.unikl.edu.my  
GitHub: [@khairulrezz4](https://github.com/khairulrezz4)  
LinkedIn: https://www.linkedin.com/in/khairul-rezza-razmi-9293b42a9/

---

## 📄 License

This project was developed for Final Year Project 2 subject and under Universiti Kuala Lumpur's student supervision.

---

## 🙏 Acknowledgments

- **Tarun Tiwari** - Phishing/benign URL dataset
- **PhiUSIIL** - Phishing dataset  
- **scikit-learn** - ML framework
- **React** - UI framework
- **Flask** - Web framework

---

**Last Updated:** December 5, 2026  
**Status:** Active Development
