# Software Supply Chain Security

This document dictates how KREDI manages dependencies, build environments, and deployment artifacts to prevent supply chain attacks.

## 1. Dependency Management
- **Strict Versioning**: Dependencies in `package.json` must use exact versions or minor-level caret ranges (`^`).
- **Overrides**: Security overrides in `package.json` are used to forcibly patch deeply nested vulnerable dependencies (e.g., overriding `braces` or `esbuild` when upstream packages are slow to update).
- **Lockfile Integrity**: The `package-lock.json` must be committed and verified during CI builds using `npm ci` rather than `npm install`.

## 2. CI/CD Environment
- All builds are executed in isolated, ephemeral GitHub Actions runners.
- Secrets are never logged to console outputs.
- Container images are built using multi-stage Dockerfiles to ensure dev-dependencies (like `eslint` or `drizzle-kit`) are not included in the production deployment image.

## 3. Artifact Signatures
- Release tags in Git must be signed by the releasing engineer's GPG/SSH key.
- The production deployment orchestrator will only deploy images corresponding to a signed release tag.

## 4. Vendor Risk Management
- New direct dependencies (`dependencies` array) must be approved by the Principal Security Architect.
- Criteria for approval include: project activity, funding model, known vulnerabilities, and amount of production code pulled in.
