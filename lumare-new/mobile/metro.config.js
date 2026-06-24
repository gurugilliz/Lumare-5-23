const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const config = getDefaultConfig(__dirname);

// Resolve @api and @theme path aliases at the Metro level
config.resolver.extraNodeModules = {
  "@api":   path.resolve(__dirname, "src/lib/api.ts"),
  "@theme": path.resolve(__dirname, "src/theme/index.ts"),
};

config.resolver.alias = {
  "@": path.resolve(__dirname, "src"),
};

module.exports = config;
