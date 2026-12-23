// Package web embeds the built web app, so one binary serves it.
package web

import "embed"

//go:embed all:dist
var DistFS embed.FS
