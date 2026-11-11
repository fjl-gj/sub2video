package handler

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestTaskKindHandlersRejectInvalidValuesBeforeDatabaseAccess(t *testing.T) {
	for _, admin := range []bool{false, true} {
		res := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(res)
		ctx.Request = httptest.NewRequest("GET", "/tasks?kind=all", nil)
		if admin {
			(&AdminHandler{}).ListTasks(ctx)
		} else {
			(&ClientHandler{}).ListTasks(ctx)
		}
		if res.Code != 400 || !strings.Contains(res.Body.String(), `"code":"INVALID_TASK_KIND"`) {
			t.Fatalf("invalid kind was not rejected: %d %s", res.Code, res.Body.String())
		}
	}
}
