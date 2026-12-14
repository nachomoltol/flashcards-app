/**
 * Si el navegador ya tiene sesión de Flashmente guardada, entra directo a la app (/decks)
 * antes de pintar la portada pública. Si la sesión hubiera caducado, la app manda al login como siempre.
 */
export function SessionRedirect() {
  const code = `try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&k.indexOf('sb-')===0&&k.slice(-11)==='-auth-token'){document.documentElement.style.visibility='hidden';location.replace('/decks');break;}}}catch(e){}`;
  return <script dangerouslySetInnerHTML={{ __html: code }} />;
}
