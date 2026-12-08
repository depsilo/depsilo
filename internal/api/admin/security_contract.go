package admin

import (
	"depsilo/internal/api/contract"
	"depsilo/internal/db"
)

func toVulnerabilityResponse(v db.Vulnerability) contract.SecurityVulnerability {
	return contract.SecurityVulnerability{
		ID: v.ID, OSVID: v.OSVID, Ecosystem: v.Ecosystem, PackageName: v.PackageName,
		AffectedRanges: v.AffectedRanges, Severity: contract.SecuritySeverity(v.Severity), CVSSScore: v.CVSSScore,
		Summary: v.Summary, Details: v.Details, Aliases: v.Aliases, References: v.References,
		PublishedAt: v.PublishedAt, ModifiedAt: v.ModifiedAt, CreatedAt: v.CreatedAt, UpdatedAt: v.UpdatedAt,
	}
}

func toVulnerabilityResponses(items []db.Vulnerability) []contract.SecurityVulnerability {
	responses := make([]contract.SecurityVulnerability, len(items))
	for i, item := range items {
		responses[i] = toVulnerabilityResponse(item)
	}
	return responses
}

func toVulnerabilityCheckResponses(items []db.VulnerabilityCheck) []contract.SecurityVulnerabilityCheck {
	responses := make([]contract.SecurityVulnerabilityCheck, len(items))
	for i, item := range items {
		responses[i] = contract.SecurityVulnerabilityCheck{
			ID: item.ID, Ecosystem: item.Ecosystem, PackageName: item.PackageName,
			HasVulnerabilities: item.HasVulnerabilities, VulnerabilityCount: item.VulnerabilityCount,
			LastFetchedAt: item.LastFetchedAt, NextFetchAt: item.NextFetchAt,
			CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		}
	}
	return responses
}
