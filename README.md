# PharmaFlow

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/pharmaflow-logo-dark.svg" />
    <img src="assets/pharmaflow-logo.svg" alt="PharmaFlow logo" width="520" />
  </picture>
  <p><strong>Pharmacy Management System</strong></p>
  <p>Manage Smarter. Serve Better.</p>
  <p>Free self-hosted pharmacy software for independent pharmacies and multi-branch operators.</p>
</div>

## Project

PharmaFlow is a planned pharmacy management and point-of-sale system designed to be installed and operated by pharmacies on infrastructure they control.

The goal is to make modern pharmacy operations software accessible without per-branch, per-user, per-terminal, or per-transaction license fees.

## License

PharmaFlow is intended to use the **PharmaFlow Free Self-Hosting License (FPSL)**, a custom source-available license.

The intended grant permits pharmacies to use the software for their own commercial pharmacy operations, with unlimited branches and users, and to modify it for internal use. Commercial resale, SaaS/hosting, paid deployment, paid installation, and paid software-specific managed services are restricted unless separately authorized in writing.

**FPSL is not an OSI-approved Open Source License.** Publicly readable source code does not by itself make a project Open Source under the OSI definition. See [LICENSE](LICENSE) for the complete terms.

## Planned capabilities

- Pharmacy POS
- Medicine and product catalog
- Inventory, stock movements, batch/lot and expiry tracking
- Purchasing, receiving, and supplier management
- Pricing, discounts, and promotions
- Multi-branch stock management
- User roles, audit history, and reports

These are project goals, not a claim that all features are implemented.

## Documentation

- [Product design (Thai)](docs/design/README.md): features, workflows, permissions, legal requirements, data model, offline operation, and self-hosting

- [Project structure (Thai)](docs/design/10-project-structure.md): where each part lives and which part may call which

## Development

You need Go 1.21 or newer (it fetches the version in `go.mod` by itself), Node.js 24 or newer, GNU Make and Docker.
On Windows, install Make with `winget install ezwinports.make`.

```
git clone https://github.com/somprasongd/pharmaflow.git
cd pharmaflow
make setup
make dev-shop
make dev
```

Open http://127.0.0.1:5173. The page asks for the account of an owner first, and then for the PIN of a person. For the first PIN, choose the name, then "ตั้ง PIN ด้วยรหัสจากเจ้าของ" and "ออกรหัสด้วยบัญชีเจ้าของ": the account of the owner gives a code to set it with. General goods can be sold for cash. A bill with a drug cannot be sold yet.

`make dev-shop` makes a made-up shop with its first owner, once for each database. It asks for the names, a login name and a password of at least 15 characters. Do not use a password that you use elsewhere.

Run `make` to see the other commands. To use your own PostgreSQL 19 instead of Docker, see [.env.example](.env.example).

## Status

Under construction. Products, goods receipts and cash sales of general goods work. A bill with a drug cannot be sold yet. Not ready for use in a pharmacy.

## Disclaimer

PharmaFlow is software, not a substitute for professional pharmacy judgment or regulatory compliance. Each deploying organization is responsible for validation, security, privacy, backups, and compliance with laws and professional requirements applicable to its operations.
