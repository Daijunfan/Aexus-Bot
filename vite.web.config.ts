import {readFileSync} from 'node:fs'
import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import {resolve} from 'node:path'

const APP_VERSION=JSON.parse(readFileSync(resolve(__dirname,'package.json'),'utf8')).version as string

function stubDeadEmojiMartPlugin(){
  const STUB_MART='\0stub:emoji-mart'
  const STUB_DATA='\0stub:emoji-mart-data'
  return{
    name:'stub-dead-emoji-mart',
    enforce:'pre' as const,
    resolveId(id:string){
      if(id==='emoji-mart')return STUB_MART
      if(id==='@emoji-mart/data')return STUB_DATA
      return null
    },
    load(id:string){
      if(id===STUB_MART)return 'export const Picker = function Picker() { return null }; export const init = () => {}; export default { Picker, init };'
      if(id===STUB_DATA)return 'export default { categories: [], emojis: {}, aliases: {}, sheet: { cols: 0, rows: 0 } };'
      return null
    },
  }
}

export default defineConfig({
  root:resolve(__dirname,'src/renderer'),
  define:{__APP_VERSION__:JSON.stringify(APP_VERSION)},
  plugins:[react(),stubDeadEmojiMartPlugin()],
  base:'./',
  build:{
    outDir:resolve(__dirname,'out/renderer'),
    emptyOutDir:true,
    cssTarget:'chrome120',
    rollupOptions:{
      input:{
        index:resolve(__dirname,'src/renderer/index.html'),
        'plugin-host':resolve(__dirname,'src/renderer/plugin-host.html'),
        'mission-notebook':resolve(__dirname,'src/renderer/mission-notebook.html'),
      }
    }
  },
  server:{host:'127.0.0.1'}
})
