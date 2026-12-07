// Applies the saved collapsed-navigation choice before first paint (CSP allows no inline scripts).
try{if(localStorage.getItem('relay.nav')==='collapsed')document.body.classList.add('navcollapsed');}catch{}
