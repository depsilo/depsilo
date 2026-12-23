// Code generated from internal/ecosystem/catalog.go and
// internal/packagepolicy/capability.go by make generate. DO NOT EDIT.

export const ecosystemCatalog = [
  {
    "id": "pypi",
    "advisories": true,
    "ruleCapability": "range"
  },
  {
    "id": "apt",
    "advisories": true,
    "ruleCapability": "package-only"
  },
  {
    "id": "npm",
    "advisories": true,
    "ruleCapability": "range"
  },
  {
    "id": "go",
    "advisories": true,
    "ruleCapability": "exact"
  },
  {
    "id": "cargo",
    "advisories": true,
    "ruleCapability": "range"
  },
  {
    "id": "maven",
    "advisories": true,
    "ruleCapability": "exact"
  },
  {
    "id": "rubygems",
    "advisories": true,
    "ruleCapability": null
  },
  {
    "id": "composer",
    "advisories": true,
    "ruleCapability": "package-only"
  },
  {
    "id": "nuget",
    "advisories": true,
    "ruleCapability": "exact"
  },
  {
    "id": "conda",
    "advisories": false,
    "ruleCapability": "exact"
  },
  {
    "id": "cran",
    "advisories": true,
    "ruleCapability": "exact"
  },
  {
    "id": "alpine",
    "advisories": false,
    "ruleCapability": "exact"
  },
  {
    "id": "helm",
    "advisories": false,
    "ruleCapability": null
  },
  {
    "id": "huggingface",
    "advisories": false,
    "ruleCapability": null
  },
  {
    "id": "docker",
    "advisories": false,
    "ruleCapability": null
  }
] as const

export type CatalogEcosystemId = (typeof ecosystemCatalog)[number]['id']

export const maliciousDatasetIds = [
  "npm",
  "pypi",
  "cargo",
  "rubygems",
  "composer",
  "nuget",
  "go",
  "maven"
] as const
