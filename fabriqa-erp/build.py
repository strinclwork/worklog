import sys
s=open('src.html',encoding='utf-8').read()
q=open(sys.argv[1],encoding='utf-8').read().replace('</script','<\\/script')
s=s.replace('/*QRLIB*/','/* qrcode-generator 1.4.4, (c) Kazuhiko Arase, MIT */\n'+q)
open('index.html','w',encoding='utf-8').write(s)
print(len(s))
