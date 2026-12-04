// Loaded only in the standalone desktop CLI child. Expose the vendor's own
// native implementation to that bundle's import without handling any secrets.
const path = require('node:path');
const {registerHooks} = require('node:module');
const {pathToFileURL} = require('node:url');
const entry = path.resolve(process.argv[1]);
const name = 'win32-' + process.arch + '-msvc';
exports.AsyncEntry = require(path.join(path.dirname(entry),'..','app.asar.unpacked','node_modules',
  '@napi-rs','keyring-' + name,'keyring.' + name + '.node')).AsyncEntry;
const parent = pathToFileURL(entry).href, url = pathToFileURL(__filename).href;
registerHooks({resolve(specifier, context, next) {
  if (specifier === '@napi-rs/keyring' && context.parentURL === parent) return {url,shortCircuit:true};
  return next(specifier,context);
}});
