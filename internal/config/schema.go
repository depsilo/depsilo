package config

// CurrentConfigVersion is the newest on-disk configuration schema understood
// by this binary. A document without config_version is read as this schema;
// newer versions fail closed so an older binary cannot silently discard keys.
const CurrentConfigVersion = 1
