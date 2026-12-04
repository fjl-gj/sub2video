package server

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/handler"
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/store"
)

func NewRouter(cfg config.Config, st *store.Store, authSvc *auth.Service, mailSvc *mail.Service) *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(sanitizedLogger())
	r.Use(cors(cfg.CORSOrigins()))
	r.MaxMultipartMemory = 16 << 20

	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "time": time.Now().UTC()})
	})

	authH := &handler.AuthHandler{Auth: authSvc, Store: st}
	clientH := &handler.ClientHandler{Store: st, Cfg: cfg}
	uploadH := &handler.UploadHandler{Store: st, UploadDir: cfg.UploadDir}
	projectH := &handler.ProjectHandler{Store: st, UploadDir: cfg.UploadDir, Cfg: cfg}
	adminH := &handler.AdminHandler{Store: st, Cfg: cfg, Mail: mailSvc}

	var rateCounter middleware.RateCounter
	if mailSvc != nil && mailSvc.Redis != nil {
		rateCounter = middleware.NewRedisRateCounter(mailSvc.Redis)
	}
	rlLogin := middleware.RateLimitByIP(rateCounter, "auth_login", 30, time.Minute)
	rlRegister := middleware.RateLimitByIP(rateCounter, "auth_register", 15, time.Minute)
	rlRecovery := middleware.RateLimitByIP(rateCounter, "auth_recovery", 15, time.Minute)
	rlRedeem := middleware.RateLimitByUser(rateCounter, "wallet_redeem", 20, time.Minute)
	rlEstimate := middleware.RateLimitByUser(rateCounter, "task_estimate", 90, time.Minute)

	v1 := r.Group("/api/v1")
	{
		a := v1.Group("/auth")
		{
			a.POST("/register", rlRegister, authH.Register)
			a.POST("/login", rlLogin, authH.Login)
			a.POST("/refresh", authH.Refresh)
			a.POST("/logout", authH.Logout)
			a.POST("/send-verify-code", rlRecovery, authH.SendVerifyCode)
			a.POST("/forgot-password", rlRecovery, authH.ForgotPassword)
			a.POST("/reset-password", rlRecovery, authH.ResetPassword)
		}
		v1.GET("/settings/public", authH.PublicSettings)

		authed := v1.Group("")
		authed.Use(middleware.JWTAuth(authSvc, st))
		{
			authed.GET("/auth/me", authH.Me)
			authed.PATCH("/auth/me", authH.UpdateProfile)

			client := authed.Group("/client")
			{
				client.GET("/overview", clientH.Overview)
				client.GET("/create/catalog", clientH.CreationCatalog)
				client.GET("/create/options", clientH.CreationOptions)
				client.GET("/images/catalog", clientH.ImageCatalog)
				client.POST("/images/estimate", rlEstimate, clientH.EstimateImage)
				client.POST("/images/tasks", clientH.CreateImage)
				client.GET("/images/tasks", clientH.ListImages)
				client.GET("/images/tasks/:id", clientH.GetImage)
				client.GET("/images/tasks/:id/result", clientH.GetImageResult)
				client.POST("/uploads", uploadH.Create)
				client.POST("/uploads/reference-audio", uploadH.CreateReferenceAudio)
				client.GET("/uploads/:id", uploadH.Get)
				client.GET("/assets/:assetId", projectH.GetAsset)
				client.GET("/storage/usage", projectH.StorageUsage)
				client.GET("/trash", clientH.ListTrash)
				client.GET("/trash/settings", clientH.TrashSettings)
				client.PATCH("/trash/settings", clientH.UpdateTrashSettings)
				client.GET("/projects", projectH.ListProjects)
				client.POST("/projects", projectH.CreateProject)
				client.GET("/projects/:id/tree", projectH.GetTree)
				client.GET("/projects/:id/roles", projectH.GetProjectRoles)
				client.PUT("/projects/:id/roles", projectH.SaveProjectRoles)
				client.GET("/projects/:id/canvas", clientH.GetCanvas)
				client.PUT("/projects/:id/canvas", clientH.SaveCanvas)
				client.GET("/projects/:id/director-board", projectH.GetDirectorBoard)
				client.PUT("/projects/:id/director-board", projectH.SaveDirectorBoard)
				client.POST("/projects/:id/director-board/shots/:shotId/candidates", projectH.AddDirectorCandidate)
				client.GET("/projects/:id/nodes", projectH.GetNodes)
				client.POST("/projects/:id/folders", projectH.CreateFolder)
				client.PATCH("/projects/:id/folders", projectH.RenameFolder)
				client.POST("/projects/:id/folders/move", projectH.MoveFolder)
				client.POST("/projects/:id/folders/delete", projectH.DeleteFolder)
				client.GET("/projects/:id/assets", projectH.ListAssets)
				client.POST("/projects/:id/uploads", projectH.Upload)
				client.DELETE("/projects/:id/files/:fileId", projectH.DeleteFile)
				client.GET("/projects/:id/files/:fileId", projectH.GetFile)
				client.POST("/projects/:id/trash", projectH.Trash)
				client.POST("/projects/:id/restore", projectH.Restore)
				client.DELETE("/projects/:id", projectH.DeleteProject)
				client.PUT("/session/current-project", projectH.SetCurrentProject)
				// The quote endpoint belongs to the retired, quote-backed contract.
				// Keep the path for deployed clients, but fail explicitly so new
				// clients cannot accidentally re-enter the legacy billing flow.
				client.POST("/tasks/quote", clientH.LegacyQuoteTask)
				client.POST("/tasks/estimate", rlEstimate, clientH.EstimateTask)
				client.POST("/tasks", clientH.CreateTask)
				client.GET("/tasks", clientH.ListTasks)
				client.GET("/tasks/:id", clientH.GetTask)
				client.POST("/tasks/:id/cancel", clientH.CancelTask)
				client.POST("/tasks/:id/trash", clientH.TrashTask)
				client.POST("/tasks/:id/restore", clientH.RestoreTask)
				client.DELETE("/tasks/:id", clientH.PurgeTask)
				client.POST("/tasks/:id/save-to-project", clientH.SaveTaskToProject)
				client.GET("/wallet", clientH.Wallet)
				client.GET("/wallet/transactions", clientH.WalletTransactions)
				client.POST("/wallet/redeem", rlRedeem, clientH.Redeem)
				client.GET("/invitations", clientH.ListInvitations)
				client.POST("/invitations", clientH.CreateInvitation)
				client.POST("/invitations/:id/revoke", clientH.RevokeInvitation)
				client.GET("/invitations/:id/uses", clientH.InvitationUses)
				client.GET("/tickets", clientH.ListTickets)
				client.POST("/tickets", clientH.CreateTicket)
			}

			admin := authed.Group("/admin")
			admin.Use(middleware.RequireAdmin())
			{
				admin.GET("/customers", adminH.ListCustomers)
				admin.GET("/image-settings", adminH.GetImageSettings)
				admin.PUT("/image-settings", adminH.SaveImageSettings)
				admin.GET("/video-pricing", adminH.GetVideoPricing)
				admin.PUT("/video-pricing", adminH.SaveVideoPricing)
				admin.POST("/customers", adminH.CreateCustomer)
				admin.PATCH("/customers/:id", adminH.UpdateCustomer)
				admin.POST("/customers/:id/reset-password", adminH.ResetCustomerPassword)
				admin.GET("/customers/:id/transactions", adminH.CustomerTransactions)
				admin.POST("/redeem-codes", adminH.IssueRedeemCode)
				admin.GET("/redeem-code-issuance", adminH.RedeemIssuanceState)
				admin.POST("/redeem-code-issuance/:requestId/resolve", adminH.ResolveRedeemIssuance)
				admin.GET("/redeem-codes", adminH.ListRedeemCodes)
				admin.GET("/redeem-codes/:id/uses", adminH.RedeemCodeUses)
				admin.POST("/redeem-codes/:id/revoke", adminH.RevokeRedeemCode)
				admin.GET("/invitation-settings", adminH.InvitationSettings)
				admin.PUT("/invitation-settings", adminH.UpdateInvitationSettings)
				admin.GET("/invitations", adminH.ListInvitations)
				admin.POST("/invitations", adminH.CreateInvitation)
				admin.POST("/invitations/:id/revoke", adminH.RevokeInvitation)
				admin.GET("/invitations/:id/uses", adminH.InvitationUses)
				admin.GET("/carriers", adminH.ListCarriers)
				admin.POST("/carriers", adminH.CreateCarrier)
				admin.PATCH("/carriers/:id", adminH.UpdateCarrier)
				admin.GET("/suppliers", adminH.ListSuppliers)
				admin.POST("/suppliers", adminH.CreateSupplier)
				admin.PATCH("/suppliers/:id", adminH.UpdateSupplier)
				admin.POST("/models", adminH.CreateModel)
				admin.PATCH("/models/:id", adminH.UpdateModel)
				admin.GET("/creation-modes", adminH.ListCreationModes)
				admin.PATCH("/creation-modes/:id", adminH.UpdateCreationMode)
				admin.GET("/model-configurations", adminH.ListModelConfigurations)
				admin.PUT("/model-configurations", adminH.UpsertModelConfiguration)
				admin.GET("/offerings", adminH.ListOfferings)
				admin.POST("/offerings", adminH.CreateOffering)
				admin.PATCH("/offerings/:id", adminH.UpdateOffering)
				admin.GET("/supplier-costs", adminH.ListSupplierCosts)
				admin.PUT("/supplier-costs", adminH.UpsertSupplierCost)
				admin.GET("/retail-pricing", adminH.ListRetailPricing)
				admin.PUT("/retail-pricing", adminH.UpsertRetailPricing)
				admin.GET("/tasks", adminH.ListTasks)
				admin.GET("/tasks/:id", adminH.GetTask)
				admin.GET("/tasks/:id/image", adminH.GetImageResult)
				admin.POST("/tasks/:id/cancel", adminH.CancelTask)
				admin.POST("/tasks/:id/reconcile", adminH.ReconcileTask)
				admin.GET("/tickets", adminH.ListTickets)
				admin.PATCH("/tickets/:id", adminH.UpdateTicket)
				admin.GET("/audit-logs", adminH.ListAuditLogs)
				admin.GET("/ops/summary", adminH.OpsSummary)
				admin.GET("/settings", adminH.GetSettings)
				admin.PUT("/settings", adminH.UpdateSettings)
				admin.POST("/settings/test-smtp", adminH.TestSMTP)
			}
		}
	}

	return r
}

func cors(allowed []string) gin.HandlerFunc {
	wildcard := false
	exact := make(map[string]bool, len(allowed))
	for _, o := range allowed {
		if o == "*" {
			wildcard = true
			continue
		}
		exact[o] = true
	}
	return func(c *gin.Context) {
		c.Writer.Header().Add("Vary", "Origin")
		reqOrigin := c.GetHeader("Origin")
		switch {
		case wildcard:
			c.Header("Access-Control-Allow-Origin", "*")
		case reqOrigin != "" && exact[reqOrigin]:
			c.Header("Access-Control-Allow-Origin", reqOrigin)
		}
		c.Header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Authorization,Content-Type,Accept,Idempotency-Key,X-Request-ID")
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
