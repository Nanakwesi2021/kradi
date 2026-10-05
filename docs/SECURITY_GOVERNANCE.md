# Security Governance

This document establishes the security roles and responsibilities for the KREDI platform, ensuring accountability across technical and operational domains.

## 1. Ownership & Responsibility

| Domain | Responsibility | Owner |
|---|---|---|
| **Platform Security** | Overall security architecture, threat modeling, and application security. | Principal Security Architect |
| **Privacy & Data Protection** | Data classification, retention policies, and compliance readiness. | Privacy/GRC Architect |
| **Infrastructure & Resilience** | Cloud security, backup verification, and disaster recovery. | Cloud/SRE Lead |
| **Incident Response** | Triage, containment, and recovery during active security incidents. | Incident Response Lead |
| **Access Governance** | Reviewing and approving privileged access requests. | Platform Owner |

*(Note: In early phases, these roles may be held by the same individuals, but the responsibilities must remain distinct.)*

## 2. Policy Enforcement
- **Default Deny**: All systems, networks, and APIs operate on a default-deny basis.
- **Least Privilege**: Users and systems are granted only the minimum permissions necessary to perform their required tasks.
- **Segregation of Duties**: No single individual should have end-to-end control over critical financial transactions or infrastructure deployments without oversight.

## 3. Training and Awareness
- All personnel with privileged access must undergo security training focused on credential management, phishing resistance, and secure operations.

## 4. Vendor and Third-Party Risk
- No third-party integration is permitted without a documented risk assessment outlining data sharing, access requirements, and revocation procedures.
- Cloud providers (e.g., Vercel, Supabase, Neon) must hold appropriate compliance attestations (e.g., SOC 2 Type II).
