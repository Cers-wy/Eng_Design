const paths = {
  home:'M2.5 13 12 2.8 21.5 13M5 13.5V21h14v-7.5',
  tasks:'M4 21V4.5Q8 1.5 12 4t8 0v10.5q-4 2.5-8 0T4 15',
  'req-pool':'M5 10.5V4q0-1 1-1h12q1 0 1 1v8.5M9 6.8h6M4 10.5h5.5l2 2H20q1.5 0 1.5 1.5v5.5Q21.5 21 20 21H4q-1.5 0-1.5-1.5V12q0-1.5 1.5-1.5Z',
  requirements:'M12 2.5 21.5 7.5 12 12.5 2.5 7.5ZM2.5 12l9.5 5 9.5-5M2.5 16.5l9.5 5 9.5-5',
  prototypes:'M19 5H5a1 1 0 0 0-1 1v12M2 18h10M16 9h5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z',
  documents:'M6 3h8l5 5v12q0 1-1 1H6q-1 0-1-1V4q0-1 1-1ZM13 3v6h6M9 13h6m-6 4h4',
  invoices:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 7l3 3 3-3m-6 4h6m-6 3h6m-3-4v6',
  tools:'M4 4h6v6H4Zm0 10h6v6H4Zm10 0h6v6h-6Zm3-11 4 4-4 4-4-4Z',
};
export function drawNavigation(root,modules,icons){
  for(const button of root.querySelectorAll('.nav-item[data-nav]')){
    const key=button.dataset.nav;
    if(!paths[key])continue;
    const svg=`<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
    button.querySelector('svg').outerHTML=svg;
    modules[key].icon='nav-'+key;
    icons['nav-'+key]=svg;
  }
}
