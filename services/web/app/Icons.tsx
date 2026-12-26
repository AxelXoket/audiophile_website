const paths = {
  search:"M20.5 20.5l-5.3-5.3M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  arrow:"M3 12h17m-7-7 7 7-7 7",
  back:"M21 12H4m7-7-7 7 7 7",
  save:"M6 3.5h12a.6.6 0 0 1 .6.6V21L12 16.4 5.4 21V4.1a.6.6 0 0 1 .6-.6Z",
  grid:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list:"M3 5h3M3 12h3M3 19h3M10 5h11M10 12h11M10 19h11",
  filter:"M2 7h3m5 0h12M2 17h12m5 0h3M10 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm9 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  down:"M6 9l6 6 6-6", plus:"M12 4v16M4 12h16", close:"M5 5l14 14M5 19 19 5",
  compare:"M12 4v16M8 20h8M4.5 7h15M4.5 7 1.5 14.5h6ZM19.5 7l-3 7.5h6Z", check:"M4 12l5 5L20 6",
  moon:"M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
  sun:"M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4",
  expand:"M5 19 19 5M6 5h13v13",
  up:"M12 21V3m-7 7 7-7 7 7",
  user:"M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4.5 20.5c.8-3.7 3.7-5.5 7.5-5.5s6.7 1.8 7.5 5.5",
  eye:"M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
};
export function Icon({name,size=20,fill=false}:{name:keyof typeof paths,size?:number,fill?:boolean}){
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={fill?"currentColor":"none"} stroke="currentColor"
    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

export function Crest(){
  return <svg width="40" height="36" viewBox="0 0 40 36" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.75" strokeLinecap="round">
    {[6,14,22,30,18,26,18,10,4].map((h,i)=><path key={i} d={"M"+(2+i*4.45)+" "+(18-h/2)+"v"+h}/>)}
  </svg>;
}
