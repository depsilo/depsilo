package admin

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/api/contract"
	"depsilo/internal/exposure"
	"depsilo/internal/middleware"
)

// PublicClientsHandler reports the clients that reached this instance from
// public networks and keeps an administrator's acknowledgement that the
// exposure is intended. The record is the running process's; the
// acknowledgement is durable and every change to it is audited.
type PublicClientsHandler struct {
	monitor *exposure.Monitor
}

func NewPublicClientsHandler(monitor *exposure.Monitor) *PublicClientsHandler {
	return &PublicClientsHandler{monitor: monitor}
}

// Get answers GET /admin/public-clients.
func (h *PublicClientsHandler) Get(c *gin.Context) {
	h.respond(c)
}

// Acknowledge answers POST /admin/public-clients/acknowledgement. It
// replaces an earlier acknowledgement.
func (h *PublicClientsHandler) Acknowledge(c *gin.Context) {
	if _, err := h.monitor.Acknowledge(c.Request.Context(), publicClientsActor(c)); err != nil {
		writePublicClientsError(c, err)
		return
	}
	h.respond(c)
}

// Withdraw answers DELETE /admin/public-clients/acknowledgement. Withdrawing
// when there is no acknowledgement changes nothing and succeeds.
func (h *PublicClientsHandler) Withdraw(c *gin.Context) {
	if _, err := h.monitor.Withdraw(c.Request.Context(), publicClientsActor(c)); err != nil {
		writePublicClientsError(c, err)
		return
	}
	h.respond(c)
}

func (h *PublicClientsHandler) respond(c *gin.Context) {
	report, err := h.monitor.Report(c.Request.Context())
	if err != nil {
		writePublicClientsError(c, err)
		return
	}
	c.JSON(http.StatusOK, publicClientsContract(report))
}

func publicClientsActor(c *gin.Context) exposure.Actor {
	principal, _ := middleware.PrincipalFromContext(c)
	return exposure.Actor{UserID: principal.ID, Username: principal.Username, ClientIP: c.ClientIP()}
}

func writePublicClientsError(c *gin.Context, err error) {
	if errors.Is(err, exposure.ErrUnavailable) {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "PUBLIC_CLIENTS_UNAVAILABLE", "message": "the public client acknowledgement is not available on this server"})
		return
	}
	zap.L().Error("public clients", zap.Error(err))
	c.JSON(http.StatusInternalServerError, gin.H{"code": "DB_ERROR", "message": "the public client acknowledgement is temporarily unavailable"})
}

// publicClientsContract copies a Monitor report into the response shape.
func publicClientsContract(report exposure.Report) contract.PublicClients {
	body := contract.PublicClients{Networks: make([]contract.PublicClientNetwork, 0, len(report.Networks))}
	for _, network := range report.Networks {
		body.Networks = append(body.Networks, contract.PublicClientNetwork{
			Network:     network.Network.String(),
			FirstSeenAt: network.FirstSeen.UTC(),
			LastSeenAt:  network.LastSeen.UTC(),
			Requests:    network.Requests,
			Routes:      publicClientRoutes(network.Routes),
		})
	}
	if report.Other != nil {
		body.Other = &contract.PublicClientOther{
			FirstSeenAt: report.Other.FirstSeen.UTC(),
			LastSeenAt:  report.Other.LastSeen.UTC(),
			Requests:    report.Other.Requests,
			Routes:      publicClientRoutes(report.Other.Routes),
		}
	}
	if report.Acknowledgement != nil {
		body.Acknowledgement = &contract.PublicClientAcknowledgement{By: report.Acknowledgement.By, At: report.Acknowledgement.At.UTC()}
	}
	return body
}

func publicClientRoutes(routes exposure.Route) []contract.PublicClientRoute {
	names := routes.Names()
	kinds := make([]contract.PublicClientRoute, len(names))
	for index, name := range names {
		kinds[index] = contract.PublicClientRoute(name)
	}
	return kinds
}
