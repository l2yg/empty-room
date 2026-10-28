class WorkspaceMessageLoad {
  begin(conversationId) {
    const token={conversationId,pending:true,messages:new Map()};
    this.current=token;return token;
  }
  isCurrent(token) {return this.current===token;}
  record(message) {
    const token=this.current;
    if(!token?.pending||token.conversationId!==message.conversationId)return;
    const previous=token.messages.get(message.id);
    if(!previous||(message.updatedAt??message.createdAt)>=(previous.updatedAt??previous.createdAt))token.messages.set(message.id,message);
  }
  resolve(token,messages) {
    if(!this.isCurrent(token))return null;
    const result=new Map(messages.map(message=>[message.id,message]));
    for(const [id,message]of token.messages){
      const previous=result.get(id);
      if(!previous||(message.updatedAt??message.createdAt)>=(previous.updatedAt??previous.createdAt))result.set(id,message);
    }
    token.pending=false;token.messages.clear();return result;
  }
  fail(token) {if(this.isCurrent(token)){token.pending=false;token.messages.clear();}}
}
if(typeof module!=='undefined'&&module.exports)module.exports={WorkspaceMessageLoad};
else window.WorkspaceMessageLoad=WorkspaceMessageLoad;
