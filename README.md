A personal website. Everything on it is password-protected: the pages, images, files and the
site source are stored encrypted in `vault/`, and the pages here only ask for the password.

To edit it, unpack the source with the password, change it, rebuild, and pack again:

```
node tools/vault.mjs unpack <password> . ../site-source
cd ../site-source && jekyll build -d ../site-built && cd -
node tools/vault.mjs pack <password> ../site-built ../site-source <out>
```
