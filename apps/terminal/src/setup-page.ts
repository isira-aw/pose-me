/** The screen shown the first time the app is opened. */
export const setupPage = `<!doctype html><meta charset="utf-8"><title>Set up</title>
<style>
 body{font:15px system-ui,sans-serif;margin:0;padding:24px;background:#f8fafc;color:#0f172a}
 h1{font-size:20px;margin:0 0 16px} label{display:block;margin:12px 0 4px}
 input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:9px;border:1px solid #cbd5e1;border-radius:6px}
 .choice{display:block;border:1px solid #cbd5e1;border-radius:8px;padding:12px;margin:8px 0;background:#fff}
 button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:6px;background:#0f766e;color:#fff;font-size:15px}
 button:disabled{opacity:.6} #msg{color:#b91c1c;margin-top:10px;white-space:pre-wrap}
</style>
<h1>Set up this computer</h1>
<form>
 <label class="choice"><input type="radio" name="mode" value="main" checked> <b>Main PC</b><br>Keeps the shop's data. Choose this if it is your only computer.</label>
 <label class="choice"><input type="radio" name="mode" value="extra"> <b>Extra till</b><br>Connects to the main PC over your shop network.</label>
 <label class="choice"><input type="radio" name="mode" value="restore"> <b>Restore a main PC</b><br>Use a backup file, for example after the old PC broke.</label>
 <div id="main">
  <label>Shop name (printed on bills)</label><input type="text" id="shopName">
  <label>Owner password (8 or more characters). User name is <b>owner</b></label><input type="password" id="password">
  <label>Password again</label><input type="password" id="again">
  <label>Owner PIN for the till (4 to 8 digits)</label><input type="password" id="pin" inputmode="numeric">
 </div>
 <button>Start</button><div id="msg"></div>
</form>
<script>
 const $ = (id) => document.getElementById(id), form = document.querySelector('form');
 const mode = () => form.elements.mode.value;
 form.onchange = () => { $('main').style.display = mode() === 'main' ? '' : 'none'; };
 form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector('button');
  if (mode() === 'main' && $('password').value !== $('again').value) { $('msg').textContent = 'The passwords do not match.'; return; }
  button.disabled = true; button.textContent = 'Setting up, this can take a minute...'; $('msg').textContent = '';
  const error = await window.setupBridge.save({ mode: mode(), shopName: $('shopName').value, password: $('password').value, pin: $('pin').value });
  if (error) { $('msg').textContent = error; button.disabled = false; button.textContent = 'Start'; }
 };
</script>`;
