// 发布状态页只读取汇总；唯一动作是核验后将已有专用窗口置前。
async function loadPreparePage(){return import('/static/prepare-page.js');}
async function vPrepare() {
  const params=new URLSearchParams(location.hash.split('?')[1]||'');
  if(params.get('format')==='video') {const {videoProjectPage,initVideoProject}=await import('/static/video-project.js');after=initVideoProject;return videoProjectPage(esc,logo);}
  const data=await api('/api/prep/status'),page=await loadPreparePage();
  after=()=>page.initPreparePage({esc,api,toast});
  const episodeId=params.get('episode');
  if(!episodeId)return page.preparePage(esc,data);
  const episode=await api('/api/episode?id='+encodeURIComponent(episodeId)).catch(()=>null);
  const source=episode
    ? `<section class="panel"><p class="note">来自作品 <a href="#/ep/${encodeURIComponent(episode.id)}">${esc(episode.name.split(/[｜|]/)[0].trim())}</a></p></section>`
    : '<p class="note" role="status">未找到来源作品，仍可查看发布记录。</p>';
  return source+page.preparePage(esc,data);
}
