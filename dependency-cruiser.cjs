/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-dist-imports",
      severity: "error",
      from: { path: "^src" },
      to: { path: "^dist(?:/|$)" },
    },
    {
      name: "core-runtime-boundary",
      severity: "error",
      from: { path: "^src/(?:protocol|domain|application)(?:/|$)" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "protocol-external-boundary",
      severity: "error",
      from: { path: "^src/protocol(?:/|$)" },
      to: {
        dependencyTypes: [
          "npm",
          "npm-bundled",
          "npm-dev",
          "npm-no-pkg",
          "npm-optional",
          "npm-peer",
          "npm-unknown",
          "undetermined",
          "unknown",
        ],
        pathNot: "(?:^|/)node_modules/zod(?:/|$)",
      },
    },
    {
      name: "domain-application-external-boundary",
      severity: "error",
      from: { path: "^src/(?:domain|application)(?:/|$)" },
      to: {
        dependencyTypes: [
          "npm",
          "npm-bundled",
          "npm-dev",
          "npm-no-pkg",
          "npm-optional",
          "npm-peer",
          "npm-unknown",
          "undetermined",
          "unknown",
        ],
      },
    },
    {
      name: "protocol-boundary",
      severity: "error",
      from: { path: "^src/protocol(?:/|$)" },
      to: { path: "^src/(?!protocol(?:/|$))" },
    },
    {
      name: "domain-boundary",
      severity: "error",
      from: { path: "^src/domain(?:/|$)" },
      to: { path: "^src/(?!domain(?:/|$)|protocol(?:/|$))" },
    },
    {
      name: "application-boundary",
      severity: "error",
      from: { path: "^src/application(?:/|$)" },
      to: {
        path: "^src/(?!application(?:/|$)|domain(?:/|$)|protocol(?:/|$))",
      },
    },
    {
      name: "adapters-boundary",
      severity: "error",
      from: { path: "^src/adapters(?:/|$)" },
      to: {
        path: "^src/(?!adapters(?:/|$)|application(?:/|$)|domain(?:/|$)|protocol(?:/|$))",
      },
    },
    {
      name: "report-boundary",
      severity: "error",
      from: { path: "^src/report(?:/|$)" },
      to: { path: "^src/(?!report(?:/|$)|domain(?:/|$)|protocol(?:/|$))" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
  },
};
