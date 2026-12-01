# Privacy and data handling

Applies to the ui-diffs package published by Isaiah Kim. Updated November 30, 2026.

## Package behavior

The guard reads the session transcript that the host exposes to its hooks and hashes the files the session wrote. The capture script loads only the URLs in your spec, in the browser you configure, and writes screenshots into one local HTML file. The product has no independent collection service or telemetry. State files, including session start times, block counts, page records and skip records, stay in a local state directory.

The package does not operate a separate account system or publisher-run data collection service. Your AI assistant, model provider, package manager, browser, and any website or dependency service you choose to use have their own data-handling policies. Using this package does not change those settings or policies.

## Your control

Choose which tasks, files, and routes you authorize the host to access. Review local outputs and remove them when no longer needed. Keep secrets and private project material out of public issue reports. Files and provider histories may remain until you delete them through the relevant filesystem or service; the package does not delete those records automatically.

## Support and terms

For a question about this package, use the repository issues without including sensitive data. Permission to install, use, and privately adapt the package is governed by [LICENSE](LICENSE).
