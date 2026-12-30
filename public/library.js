const $ = id => document.getElementById(id);

export function libraryControls({request,showShelf,copy}) {
  const dialog = $('libraryAccess');
  const form = $('agentForm');
  const notice = $('libraryNotice');
  let issued, allowed = false;

  function reset() {
    issued = null;
    form.reset();
    form.hidden = $('agentSetup').hidden = true;
    $('addAgent').hidden = false;
    notice.textContent = $('libraryError').textContent = '';
  }

  function update({labelAccess,libraryAgents = []}) {
    allowed = !!labelAccess.library;
    $('libraryMuse').hidden = !labelAccess.enabled;
    $('allowMuse').checked = allowed;
    $('addAgent').lastChild.textContent = labelAccess.enabled || libraryAgents.length ? 'Add another agent' : 'Add an agent';
    if (issued && !libraryAgents.some(agent=>agent.id === issued.id)) reset();
    $('libraryAgents').replaceChildren(...libraryAgents.map(({name,id})=>{
      const row = document.createElement('div');
      const title = document.createElement('b');
      title.textContent = name;
      const revoke = document.createElement('button');
      revoke.className = 'link';
      revoke.textContent = 'Revoke';
      revoke.setAttribute('aria-label','Revoke access for '+name);
      revoke.onclick = ()=>{
        if (confirm(`Revoke library access for ${name}?`)) configure('library-access',{action:'revoke',id});
      };
      row.append(title,revoke);
      return row;
    }));
  }

  async function configure(path,body) {
    dialog.inert = true;
    notice.textContent = $('libraryError').textContent = '';
    try {
      const result = await request(path,body);
      if (result.key) {
        issued = {key:result.key,id:result.id};
        form.hidden = true;
        $('agentSetup').hidden = false;
      }
      showShelf(await request('shelf'));
    } catch (e) {
      $('allowMuse').checked = allowed;
      $('libraryError').textContent = e.status ? e.message : 'Check your connection and refresh the shelf.';
    } finally {
      dialog.inert = false;
      if (issued) $('copyLibrarySetup').focus();
    }
  }

  $('librarySettings').onclick = ()=>dialog.showModal();
  $('allowMuse').onchange = ()=>configure('label-access',{action:'library',library:$('allowMuse').checked});
  $('addAgent').onclick = ()=>{
    reset();
    $('addAgent').hidden = true;
    form.hidden = false;
    $('agentName').focus();
  };
  $('cancelAgent').onclick = reset;
  form.onsubmit = e=>{
    e.preventDefault();
    configure('library-access',{action:'create',name:$('agentName').value.trim()});
  };
  $('copyMuseGuide').onclick = ()=>copy(
    `Please install or update the Coffeed enrichment and library integration using ${location.origin}/coffee-enrichment.txt?v=3 and confirm when ready.`,
    'Muse instructions copied. No key included.','libraryNotice');
  $('copyLibrarySetup').onclick = ()=>copy(
    `Connect to my read-only Coffeed library using ${location.origin}/api/library/openapi.json. Ask for the library key in a secure credential field only. Use it only as a Bearer token on ${location.origin}, without redirects. Start with list_coffees and use get_coffee on demand. Keep my journal private; use only public product details in searches.`,
    'Instructions copied. No key included.','libraryNotice');
  $('copyLibraryKey').onclick = ()=>copy(issued.key,'Key copied. Use a secure credential field only.','libraryNotice');
  dialog.oncancel = e=>{ if (dialog.inert) e.preventDefault(); };
  dialog.onclose = reset;
  return {update};
}
