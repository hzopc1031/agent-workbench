// HTTP routes for the plugin page. They sit behind the workbench's own request gate
// (Host, forwarded headers, Origin) and, for the public entrance, behind the remote
// view's login. Nothing here runs a plugin or any command: it reads manifests and
// edits the registry through tool-plugins.mjs.
import { builtinTools } from './studio-tool-catalog.mjs';
import { checkManifestPath, listPlugins, pluginDetail, previewPlugin, registerPlugin, removePlugin, setPluginEnabled } from './tool-plugins.mjs';

const fail = (status, message, extra = {}) => Object.assign(Error(message), { status, ...extra });
const builtinIds = () => builtinTools.map(tool => tool.id);
const pluginId = value => {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{1,30}$/.test(value)) throw fail(400, '插件 id 无效');
  return value;
};

export function pluginRoutes({ usage = () => [] } = {}) {
  const usedBy = id => usage().filter(item => typeof item.toolId === 'string' && item.toolId.startsWith(id + '.'));
  const wrap = action => { try { return action(); } catch (error) { throw error.status ? error : fail(400, error.message); } };
  return {
    handles: key => key === '/api/plugins' || key.startsWith('/api/plugins/'),
    get(req, key, params) {
      if (key === '/api/plugins') return { plugins: listPlugins().map(item => ({ ...item, usedBy: usedBy(item.id) })) };
      if (key === '/api/plugins/detail') {
        const id = pluginId(params.get('id'));
        return wrap(() => ({ ...pluginDetail(id), usedBy: usedBy(id) }));
      }
      throw fail(404, '接口不存在');
    },
    post(req, key, input) {
      if (key === '/api/plugins/preview') return wrap(() => {
        const preview = previewPlugin(checkManifestPath(input.manifest), { builtinIds: builtinIds() });
        return { ...preview, usedBy: usedBy(preview.id) };
      });
      if (input.confirmed !== true) throw fail(400, '请先确认');
      if (key === '/api/plugins/register') return wrap(() => {
        if (typeof input.digest !== 'string' || !/^[a-f\d]{64}$/.test(input.digest)) throw fail(400, '缺少预览时的包摘要');
        const { entry } = registerPlugin(checkManifestPath(input.manifest), { expectDigest: input.digest, builtinIds: builtinIds() });
        return { plugin: entry };
      });
      const id = pluginId(input.id);
      const users = usedBy(id);
      if ((key === '/api/plugins/remove' || (key === '/api/plugins/state' && input.enabled === false)) && users.length && input.acknowledgeUsage !== true)
        throw fail(409, '有工作流或 Agent 正在使用这个插件的工具，请确认后再操作', { usedBy: users });
      if (key === '/api/plugins/state') {
        if (typeof input.enabled !== 'boolean') throw fail(400, '缺少启用状态');
        return wrap(() => ({ plugin: setPluginEnabled(id, input.enabled).entry }));
      }
      if (key === '/api/plugins/remove') return wrap(() => { removePlugin(id); return { removed: id }; });
      throw fail(404, '接口不存在');
    }
  };
}
