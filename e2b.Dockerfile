# Slim E2B template: `dev-env`
# Build:  e2b template create dev-env -d e2b.Dockerfile
# Used by Sandbox.create('dev-env')

FROM e2bdev/base

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    python3-pip \
    python3-venv \
    nodejs \
    npm \
    build-essential \
    whois \
    dnsutils \
    nmap \
    jq \
    sqlite3 \
    exploitdb \
  && rm -rf /var/lib/apt/lists/*

# Install Metasploit Framework (This is heavy)
RUN curl https://raw.githubusercontent.com/rapid7/metasploit-omnibus/master/config/templates/metasploit-framework-wrappers/msfupdate.erb > /tmp/msfinstall && \
    chmod 755 /tmp/msfinstall && \
    /tmp/msfinstall && \
    rm /tmp/msfinstall

# Security Audit Mode: static analysis for Python (bandit). Node.js uses the
# built-in `npm audit` (no extra install needed).
# OSINT Arsenal: requests, python-whois, sherlock, holehe, aarya, phone-locator.
# Web Testing
RUN pip3 install --no-cache-dir \
    bandit \
    requests \
    python-whois \
    sherlock-project \
    holehe \
    aarya \
    phone-locator \
    flask \
    --break-system-packages \
  || pip3 install --no-cache-dir \
    bandit \
    requests \
    python-whois \
    sherlock-project \
    holehe \
    aarya \
    phone-locator \
    flask \
  || python3 -m pip install --no-cache-dir \
    bandit \
    requests \
    python-whois \
    sherlock-project \
    holehe \
    aarya \
    phone-locator \
    flask