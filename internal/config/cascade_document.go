package config

import (
	"bytes"
	"fmt"
	"strconv"
	"strings"

	"github.com/pelletier/go-toml/v2/unstable"
)

// cascadeDocumentIndex records the byte ranges patchCascadeDocument may edit.
// Only the [cascade] table and its [[cascade.peers]] array tables are ever
// touched, wherever they stand, so comments and operator-owned keys elsewhere
// survive verbatim.
type cascadeDocumentIndex struct {
	hasSection bool
	sectionEnd int
	values     map[string]cascadeKeyRange
	peerBlocks []documentRange
	newline    string
}

type cascadeKeyRange struct {
	valueStart, valueEnd int
	lineStart, lineEnd   int
}

type documentRange struct {
	start, end int
}

type cascadeKeyValue struct {
	key   string
	value any
}

func patchCascadeDocument(
	document []byte,
	settings CascadeConfig,
	patch CascadeConfigPatch,
) ([]byte, error) {
	index, err := indexCascadeDocument(document)
	if err != nil {
		return nil, err
	}

	edits := make([]documentEdit, 0, len(index.values)+len(index.peerBlocks)+1)

	updates := make([]cascadeKeyValue, 0, 5)
	if patch.Enabled != nil {
		updates = append(updates, cascadeKeyValue{"enabled", settings.Enabled})
	}
	if patch.SharedToken != nil && settings.Token != "" {
		updates = append(updates, cascadeKeyValue{"token", settings.Token})
	}
	if patch.MaxHops != nil {
		updates = append(updates, cascadeKeyValue{"max_hops", settings.MaxHops})
	}
	if patch.MaxTTL != nil {
		updates = append(updates, cascadeKeyValue{"max_ttl", compactDuration(settings.MaxTTL)})
	}
	if patch.AllowInsecureHTTP != nil {
		updates = append(updates, cascadeKeyValue{"allow_insecure_http", settings.AllowInsecureHTTP})
	}
	if patch.DirectFallback != nil {
		updates = append(updates, cascadeKeyValue{"direct_fallback", settings.DirectFallback})
	}
	if patch.SharedToken != nil && settings.Token == "" {
		if existing, ok := index.values["token"]; ok {
			edits = append(edits, documentEdit{start: existing.lineStart, end: existing.lineEnd})
		}
	}
	missing := make([]cascadeKeyValue, 0, len(updates))
	for _, update := range updates {
		if existing, ok := index.values[update.key]; ok {
			edits = append(edits, documentEdit{
				start:       existing.valueStart,
				end:         existing.valueEnd,
				replacement: renderCascadeScalar(update.value),
			})
			continue
		}
		missing = append(missing, update)
	}

	// Each new peer takes the place of one existing block, so tables and
	// comments between the blocks stay where they are. Peers left over follow
	// the last block, or the section when there is none.
	added := ""
	if patch.Peers != nil {
		blocks, peers := index.peerBlocks, settings.Peers
		for i, block := range blocks {
			switch {
			case i >= len(peers):
				edits = append(edits, documentEdit{start: block.start, end: endOfRemoval(document, block)})
			case i == len(blocks)-1:
				edits = append(edits, documentEdit{start: block.start, end: block.end, replacement: []byte(renderCascadePeers(peers[i:], index.newline))})
			default:
				edits = append(edits, documentEdit{start: block.start, end: block.end, replacement: []byte(renderCascadePeers(peers[i:i+1], index.newline))})
			}
		}
		if len(blocks) == 0 {
			added = renderCascadePeers(peers, index.newline)
		}
	}

	text := renderCascadeKeys(missing, index.newline)
	if text != "" && added != "" {
		text += index.newline
	}
	text += added
	if text != "" {
		at := index.sectionEnd
		if !index.hasSection {
			at = len(document)
			text = "[cascade]" + index.newline + text
			if at > 0 {
				text = index.newline + text
			}
		}
		if at > 0 && document[at-1] != '\n' {
			text = index.newline + text
		}
		// Last, so that it lands before a peer block that starts at the same
		// offset (see applyDocumentEdits).
		edits = append(edits, documentEdit{start: at, end: at, replacement: []byte(text)})
	}
	return applyDocumentEdits(document, edits), nil
}

// endOfRemoval extends the removal of a block over the blank lines after it
// when a blank line also stands before it, so that one separator remains.
func endOfRemoval(document []byte, block documentRange) int {
	end := block.end
	if block.start > 0 && !isBlankLine(document[lineStartAt(document, block.start-1):block.start]) {
		return end
	}
	for end < len(document) {
		next := lineEndAt(document, end)
		if !isBlankLine(document[end:next]) {
			break
		}
		end = next
	}
	return end
}

func isBlankLine(line []byte) bool {
	return len(bytes.TrimSpace(line)) == 0
}

func indexCascadeDocument(document []byte) (cascadeDocumentIndex, error) {
	index := cascadeDocumentIndex{
		values:  make(map[string]cascadeKeyRange),
		newline: documentNewline(document),
	}

	var parser unstable.Parser
	parser.KeepComments = true
	parser.Reset(document)
	var tablePath []string
	for parser.NextExpression() {
		expression := parser.Expression()
		switch expression.Kind {
		case unstable.Table, unstable.ArrayTable:
			path := nodeKey(expression)
			tablePath = path
			if isCascadePeersPath(path) {
				index.peerBlocks = append(index.peerBlocks, documentRange{
					start: lineStartAt(document, firstKeyOffset(expression)),
					end:   lineEndAt(document, lastNodeEnd(expression)),
				})
			}
			if len(path) == 1 && path[0] == "cascade" {
				index.hasSection = true
				index.sectionEnd = lineEndAt(document, lastNodeEnd(expression))
			}
		case unstable.KeyValue:
			key := nodeKey(expression)
			if len(tablePath) == 0 && len(key) == 1 && key[0] == "cascade" {
				return cascadeDocumentIndex{}, fmt.Errorf(
					"cascade is an inline table; convert it to a [cascade] table before editing it here",
				)
			}
			if isCascadePeersPath(tablePath) {
				// The block ends with its last field: a comment after it may
				// describe the next table.
				index.peerBlocks[len(index.peerBlocks)-1].end = lineEndAt(document, lastNodeEnd(expression))
				continue
			}
			if len(tablePath) != 1 || tablePath[0] != "cascade" || len(key) != 1 {
				continue
			}
			value := expression.Value()
			valueStart := int(value.Raw.Offset)
			valueEnd := int(value.Raw.Offset + value.Raw.Length)
			lineStart := lineStartAt(document, firstKeyOffset(expression))
			lineEnd := lineEndAt(document, lastNodeEnd(expression))
			if valueEnd <= valueStart {
				// The unstable parser does not expose a Raw range for boolean
				// values. Fall back to the token after '=' on the same line.
				valueStart, valueEnd = cascadeInlineValueRange(document, lineStart, lineEnd)
			}
			index.values[key[0]] = cascadeKeyRange{
				valueStart: valueStart,
				valueEnd:   valueEnd,
				lineStart:  lineStart,
				lineEnd:    lineEnd,
			}
			index.sectionEnd = lineEnd
		}
	}
	if err := parser.Error(); err != nil {
		return cascadeDocumentIndex{}, fmt.Errorf("parse cascade configuration: %w", err)
	}
	return index, nil
}

func isCascadePeersPath(path []string) bool {
	return len(path) == 2 && path[0] == "cascade" && path[1] == "peers"
}

// cascadeInlineValueRange returns the token between '=' and the end of an
// inline value (whitespace, comment, or line end). It is used when the parser
// node carries no Raw range.
func cascadeInlineValueRange(document []byte, lineStart, lineEnd int) (int, int) {
	contentEnd := lineEnd
	for contentEnd > lineStart && (document[contentEnd-1] == '\n' || document[contentEnd-1] == '\r') {
		contentEnd--
	}
	equals := bytes.IndexByte(document[lineStart:contentEnd], '=')
	if equals < 0 {
		return lineStart, lineStart
	}
	start := lineStart + equals + 1
	for start < contentEnd && (document[start] == ' ' || document[start] == '\t') {
		start++
	}
	end := start
	for end < contentEnd && document[end] != ' ' && document[end] != '\t' && document[end] != '#' {
		end++
	}
	return start, end
}

func renderCascadeKeys(keys []cascadeKeyValue, newline string) string {
	if len(keys) == 0 {
		return ""
	}
	var builder strings.Builder
	for _, entry := range keys {
		builder.WriteString(entry.key)
		builder.WriteString(" = ")
		builder.Write(renderCascadeScalar(entry.value))
		builder.WriteString(newline)
	}
	return builder.String()
}

func renderCascadeScalar(value any) []byte {
	switch typed := value.(type) {
	case bool:
		if typed {
			return []byte("true")
		}
		return []byte("false")
	case int:
		return []byte(strconv.Itoa(typed))
	case string:
		return []byte(strconv.Quote(typed))
	default:
		panic(fmt.Sprintf("unsupported cascade value type %T", value))
	}
}

func renderCascadePeers(peers []CascadePeerConfig, newline string) string {
	var builder strings.Builder
	for index, peer := range peers {
		if index > 0 {
			builder.WriteString(newline)
		}
		builder.WriteString("[[cascade.peers]]" + newline)
		builder.WriteString(fmt.Sprintf("name = %s%s", strconv.Quote(peer.Name), newline))
		builder.WriteString(fmt.Sprintf("url = %s%s", strconv.Quote(peer.URL), newline))
		if peer.Token != "" {
			builder.WriteString(fmt.Sprintf("token = %s%s", strconv.Quote(peer.Token), newline))
		}
		if peer.ForwardCredentials {
			builder.WriteString("forward_credentials = true" + newline)
		}
	}
	return builder.String()
}
