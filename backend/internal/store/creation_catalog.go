package store

import (
	"errors"
	"time"
)

var ErrPromptRequired = errors.New("请先填写画面描述")

var errSupplierCostUnavailable = errors.New("当前供给暂无成本规则")

type CreationMode struct {
	ID          string
	Code        string
	Name        string
	Description string
	Status      string
	SortOrder   int
}

type CreationCatalogModel struct {
	ID          string
	CarrierID   string
	CarrierCode string
	CarrierName string
	Code        string
	Name        string
	Description string
	Modes       []string
}

type CreationCatalog struct {
	Modes    []CreationMode
	Carriers []Carrier
	Models   []CreationCatalogModel
}

type CreationOptions struct {
	Durations              []int
	Resolutions            []string
	AspectRatios           []string
	SupportsGeneratedAudio bool
	MaxReferenceAudios     int
	MinImages              int
	MaxImages              int
	DefaultDuration        int
	DefaultResolution      string
}

type SupplierOffering struct {
	ID                      string
	ExecutionID             string
	LegacyOfferingID        string
	SupplierID              string
	SupplierCode            string
	SupplierName            string
	SupplierBaseURL         string
	SupplierAuthHeader      string
	SupplierTokenConfigured bool
	ModelID                 string
	ModelCode               string
	ModelName               string
	CarrierName             string
	ModeID                  string
	ModeCode                string
	ModeName                string
	Name                    string
	UpstreamWorkflowID      string
	ExecutionType           string
	APIModelCode            string
	APIVersion              string
	WorkflowCode            string
	AdapterCode             string
	Enabled                 bool
	HealthStatus            string
	QuotaStatus             string
	Priority                int
	MinDurationSec          int
	MaxDurationSec          int
	Resolutions             []string
	AspectRatios            []string
	MinImages               int
	MaxImages               int
	SupportsGeneratedAudio  bool
	ParameterMapping        map[string]any
	PeakCostPerSecond       float64
	OffpeakCostPerSecond    float64
}

// DirectRouteRequest is the client creation contract used for both estimates
// and task submission. Execution details are deliberately absent.
type DirectRouteRequest struct {
	ModeID          string
	CarrierID       string
	ModelID         string
	DurationSeconds int
	Resolution      string
	AspectRatio     string
	GenerateAudio   bool
	// ImageCount is derived from client source references and is used only for
	// capability filtering. The task snapshot remains the dispatch authority.
	ImageCount          int
	ReferenceAudioCount int
	// SupplierTokenFallback is an internal runtime credential hint. It is
	// populated by the handler from configuration and is never client input.
	SupplierTokenFallback string
}

// ResolvedRoute is an internal route selected from API and workflow
// executions. Never serialize this type directly to a client response.
type ResolvedRoute struct {
	Mode             *CreationMode
	Model            *CreationCatalogModel
	Offering         *SupplierOffering
	CostRuleID       string
	CostVersion      string
	CostPerSecond    float64
	Retail           *RetailPriceRule
	Total            float64
	PricingTime      time.Time
	CostPeriod       string
	PricingMode      string
	Multiplier       float64
	MultiplierSource string
	PricingRevision  int64
}

type RetailPriceRule struct {
	ID             string
	ModeID         string
	ModeCode       string
	ModeName       string
	ModelID        string
	ModelCode      string
	ModelName      string
	CarrierName    string
	Resolution     string
	GenerateAudio  bool
	Name           string
	PricePerSecond float64
	Version        string
	Status         string
}

type SupplierCostRule struct {
	ID               string
	OfferingID       string
	ExecutionID      string
	Resolution       string
	GenerateAudio    bool
	PeakPerSecond    float64
	OffpeakPerSecond float64
	Currency         string
	Version          string
	Status           string
}

// ModelConfiguration is the administrator-facing ownership of a model's
// support for one fixed client workflow. The underlying relationship remains
// compatible with existing quote snapshots while the management surface is
// migrated away from workflow-owned policies.
type ModelConfiguration struct {
	ModelID              string
	ModelCode            string
	ModelName            string
	CarrierID            string
	CarrierName          string
	WorkflowID           string
	WorkflowName         string
	Enabled              bool
	RecommendationRank   int
	DisplayBadge         string
	DefaultDuration      int
	DefaultResolution    string
	PreferredExecutionID *string
	Revision             int64
}

type AdminCreationMode struct{ CreationMode }
