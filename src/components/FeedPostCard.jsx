import React, { useState, useRef, useEffect, useCallback } from "react";
import ReactDOM from "react-dom";
import { C, NPCS } from "../constants.js";
import supabase from "../supabase.js";
import { timeAgo, logChartEvent } from "../utils.js";
import ModerationMenu from "./ModerationMenu.jsx";
import { getBlockedUserIds, getHiddenContentIds } from "../moderationUtils.js";
import { Avatar } from "./Avatar.jsx";
import { PixelCornerBox } from "./PixelCornerBox.jsx";
import { useGamesInCommon } from "../hooks/useGamesInCommon.js";
import { FoundingBadge, NPCBadge, Badge } from "./FoundingBadge.jsx";
import { ExitModal, LinkPreviewFetcher, LinkPreviewCard } from "./LinkPreview.jsx";
import { SharePostButton } from "./ShareButton.jsx";
import Icon from "./Icon.jsx";

function renderPostContent(content, taggedUsers, setCurrentPlayer, setCurrentNPC, setActivePage) {
  if (!content) return null;
  if (!taggedUsers?.length) return <span>{content}</span>;

  const mentionMap = {};
  taggedUsers.forEach(u => {
    const byHandle = (u.handle || "").replace("@", "").toLowerCase();
    const byName = (u.name || "").replace(/\s+/g, "").toLowerCase();
    if (byHandle) mentionMap[byHandle] = u;
    if (byName && byName !== byHandle) mentionMap[byName] = u;
  });

  const parts = content.split(/(@\S+)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("@")) {
          const key = part.slice(1).toLowerCase();
          const tagged = mentionMap[key];
          if (tagged) {
            return (
              <span key={i}
                onClick={e => {
                  e.stopPropagation();
                  if (tagged.type === "npc") { setCurrentNPC(tagged.id); setActivePage("npc"); window.history.pushState({ page: "npc", npcId: tagged.id }, "", `/npc/${tagged.id}`); }
                  else { setCurrentPlayer(tagged.id); setActivePage("player"); window.history.pushState({ page: "player", playerId: tagged.id }, "", `/player/${tagged.handle?.replace("@", "") || tagged.id}`); }
                }}
                style={{ color: tagged.type === "npc" ? "#f59e0b" : "#38bdf8", fontWeight: 600, cursor: "pointer" }}>
                {part}
              </span>
            );
          }
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function FeedPostCard({ post, onLike, setActivePage, setCurrentGame, setCurrentNPC, setCurrentPlayer, currentUser, isMobile, isGuest, onSignIn, onQuestTrigger, readOnly, onCommentReply, onExit, autoExpandComments, onUserBlocked }) {
  const [showComments, setShowComments] = useState(!!autoExpandComments);

  // useState's initializer only runs once on mount — if this post was already
  // rendered (e.g. loaded in the initial feed batch) before targetPostId was set
  // from a notification click, autoExpandComments flips to true AFTER mount and
  // the initializer above won't catch it. This effect handles that case.
  useEffect(() => {
    if (autoExpandComments) setShowComments(true);
  }, [autoExpandComments]);
  const [localPost, setLocalPost] = useState(post);
  const [commentText, setCommentText] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [showPostMenu, setShowPostMenu] = useState(false);
  const [liveComments, setLiveComments] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const commentInputRef = useRef(null);
  const [commentLinkPreview, setCommentLinkPreview] = useState(null);
  const [commentLinkWarning, setCommentLinkWarning] = useState(null);
  const [commentLinkLoading, setCommentLinkLoading] = useState(false);
  let commentLinkDebounce = null;
  const similarity = useGamesInCommon(currentUser?.id, post.user?.isNPC ? null : post.user_id);

  useEffect(() => {
    setLocalPost(prev => ({ ...prev, likes: post.likes }));
  }, [post.likes]);

  useEffect(() => {
    setLocalPost(prev => ({ ...prev, liked: post.liked || false }));
  }, [post.liked]);

  useEffect(() => {
    setLocalPost(post);
  }, [post.id]);

  useEffect(() => {
    if (replyTo) {
      commentInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      commentInputRef.current?.focus();
    }
  }, [replyTo]);

  const [taggedGameName, setTaggedGameName] = useState(null);

  useEffect(() => {
    const gameId = post.game_tag || post.gameId;
    if (!gameId) return;
    supabase.from("games").select("name").eq("id", gameId).single().then(({ data }) => {
      if (data) setTaggedGameName(data.name);
    });
  }, [post.game_tag, post.gameId]);

  const deletePost = async () => {
    if (!post.id || !post.id.includes('-')) return;
    if (!window.confirm("Delete this post?")) return;
    const { error } = await supabase.from("posts").delete().eq("id", post.id);
    if (error) { console.error("[deletePost] error:", error); return; }
    setLocalPost(p => ({ ...p, deleted: true }));
  };

  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(post.content || "");

  const saveEdit = async () => {
    if (!editText.trim()) return;
    const { error } = await supabase.from("posts").update({ content: editText.trim() }).eq("id", post.id);
    if (error) { console.error("[saveEdit] error:", error); return; }
    setLocalPost(p => ({ ...p, content: editText.trim() }));
    setEditing(false);
  };

  const deleteComment = async (commentId) => {
    const { error } = await supabase.from("comments").delete().eq("id", commentId);
    if (error) { console.error("[deleteComment] error:", error); return; }
    setLiveComments(prev => (prev || []).filter(c => c.id !== commentId));
  };

  const [editingComment, setEditingComment] = useState(null); // { id, text, game_tag }
  const [editTaggedGame, setEditTaggedGame] = useState(null);
  const [editTaggedGameName, setEditTaggedGameName] = useState(null);
  const [editMentionResults, setEditMentionResults] = useState([]);
  const [editMentionIndex, setEditMentionIndex] = useState(0);

  const saveCommentEdit = async () => {
    if (!editingComment?.text?.trim()) return;
    const { error } = await supabase.from("comments")
      .update({ content: editingComment.text, game_tag: editTaggedGame || null })
      .eq("id", editingComment.id);
    if (error) { console.error("[saveCommentEdit] error:", error); return; }
    setLiveComments(prev => (prev || []).map(c => c.id === editingComment.id ? { ...c, content: editingComment.text, game_tag: editTaggedGame || null } : c));
    if (editTaggedGame && editTaggedGameName) {
      setCommentGameNames(prev => ({ ...prev, [editTaggedGame]: editTaggedGameName }));
    }
    setEditingComment(null);
    setEditTaggedGame(null);
    setEditTaggedGameName(null);
    setEditMentionResults([]);
  };

  const handleEditTextChange = async (e) => {
    const val = e.target.value;
    const cursorPos = e.target.selectionStart;
    setEditingComment(prev => ({ ...prev, text: val }));
    const q = getActiveMention(val, cursorPos);
    if (q) {
      const [playersRes, npcsRes, gamesRes, igdbRes] = await Promise.allSettled([
        supabase.from("profiles").select("id, username, handle, avatar_initials").or(`username.ilike.%${q}%,handle.ilike.%${q}%`).limit(3),
        supabase.from("npcs").select("id, name, handle, avatar_initials").or(`name.ilike.%${q}%,handle.ilike.%${q}%`).eq("is_active", true).limit(2),
        supabase.from("games").select("id, name").ilike("name", `%${q}%`).limit(5),
        fetch("/api/igdb", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q }) }).then(r => r.json()).catch(() => ({ games: [] })),
      ]);
      const players = (playersRes.status === "fulfilled" ? (playersRes.value.data || []) : []).map(p => ({ ...p, _type: "player" }));
      const npcs = (npcsRes.status === "fulfilled" ? (npcsRes.value.data || []) : []).map(n => ({ ...n, _type: "npc" }));
      const localGames = (gamesRes.status === "fulfilled" ? (gamesRes.value.data || []) : []).map(g => ({ ...g, _type: "game", handle: g.name }));
      const igdbGames = igdbRes.status === "fulfilled" ? (igdbRes.value.games || []) : [];
      const localNames = new Set(localGames.map(g => g.name.toLowerCase()));
      const newFromIGDB = igdbGames.filter(g => !localNames.has(g.name.toLowerCase())).map(g => ({ ...g, _type: "game", _fromIGDB: true, handle: g.name }));
      setEditMentionResults([...players, ...npcs, ...localGames, ...newFromIGDB].slice(0, 8));
      setEditMentionIndex(0);
    } else {
      setEditMentionResults([]);
    }
  };

  const editCursorRef = useRef(null);

  const selectEditMention = async (item) => {
    const text = editingComment.text;
    const cursorPos = editCursorRef.current ?? text.length;
    const textToCursor = text.slice(0, cursorPos);
    const atIdx = textToCursor.lastIndexOf("@");
    const beforeAt = text.slice(0, atIdx);
    const afterCursor = text.slice(cursorPos);

    if (item._type === "game") {
      let gameId = item.id;
      let gameName = item.name;
      if (item._fromIGDB) {
        const inserted = await addCommentGameFromIGDB(item);
        if (!inserted) return;
        gameId = inserted.id;
        gameName = inserted.name;
      }
      setEditTaggedGame(gameId);
      setEditTaggedGameName(gameName);
      setEditingComment(prev => ({ ...prev, text: beforeAt + "@" + gameName + " " + afterCursor }));
      setEditMentionResults([]);
      setEditDropdownPos(null);
      return;
    }
    const displayName = item._type === "npc"
      ? (item.handle?.replace("@", "") || item.name)
      : (item.handle?.replace("@", "") || item.username);
    setEditingComment(prev => ({ ...prev, text: beforeAt + "@" + displayName + " " + afterCursor }));
    setEditMentionResults([]);
    setEditDropdownPos(null);
  };

  const toggleLike = async () => {
    if (isGuest) { onSignIn?.("Like posts and join the conversation."); return; }
    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (!authUser) return;
    const newLiked = !localPost.liked;
    setLocalPost(p => ({ ...p, liked: newLiked }));
    if (post.id && typeof post.id === 'string' && post.id.includes('-')) {
      if (newLiked) {
        await supabase.from("post_likes").upsert({ post_id: post.id, user_id: authUser.id });
        await supabase.rpc("increment_likes", { row_id: post.id });
      } else {
        await supabase.from("post_likes").delete().eq("post_id", post.id).eq("user_id", authUser.id);
        await supabase.rpc("decrement_likes", { row_id: post.id });
      }
      const { data: fresh } = await supabase.from("posts").select("likes").eq("id", post.id).single();
      if (fresh) setLocalPost(p => ({ ...p, likes: fresh.likes }));
      if (newLiked && post.user_id && post.user_id !== authUser.id) {
        supabase.rpc("increment_quest_progress", { p_user_id: post.user_id, p_trigger: "like_received" }).then(() => onQuestTrigger?.());
      }
    }
  };

  const [commentReactions, setCommentReactions] = useState({});

  const loadComments = async () => {
    if (!post.id || !post.id.includes('-')) return;
    const [blockedIds, hiddenIds] = currentUser
      ? await Promise.all([getBlockedUserIds(currentUser.id), getHiddenContentIds(currentUser.id, "comment")])
      : [new Set(), new Set()];
    let commentQuery = supabase
      .from("comments")
      .select("*, profiles(username, handle, avatar_initials, is_founding, active_ring, avatar_config)")
      .eq("post_id", post.id)
      .eq("moderator_hidden", false)
      .order("created_at", { ascending: true });
    if (blockedIds.size > 0) commentQuery = commentQuery.not("user_id", "in", `(${[...blockedIds].join(",")})`);
    if (hiddenIds.size > 0) commentQuery = commentQuery.not("id", "in", `(${[...hiddenIds].join(",")})`);
    const { data, error } = await commentQuery;
    if (!error && data) {
      const npcIds = [...new Set(data.filter(c => c.npc_id).map(c => c.npc_id))];
      let npcMap = {};
      if (npcIds.length > 0) {
        const { data: npcData } = await supabase.from("npcs").select("id, name, handle, avatar_initials").in("id", npcIds);
        (npcData || []).forEach(n => { npcMap[n.id] = n; });
      }
      const withNPCs = data.map(c => c.npc_id ? { ...c, npcs: npcMap[c.npc_id] || null } : c);
      setLiveComments(withNPCs);
      resolveCommentGameNames(withNPCs);
      const ids = withNPCs.map(c => c.id);
      if (ids.length > 0) {
        const { data: reactions } = await supabase
          .from("comment_reactions")
          .select("comment_id, user_id, emoji")
          .in("comment_id", ids);
        if (reactions) {
          const { data: { user: authUser } } = await supabase.auth.getUser();
          const map = {};
          reactions.forEach(r => {
            if (!map[r.comment_id]) map[r.comment_id] = { count: 0, userReacted: false };
            map[r.comment_id].count++;
            if (authUser && r.user_id === authUser.id) map[r.comment_id].userReacted = true;
          });
          setCommentReactions(map);
        }
      }
    }
  };

  const toggleCommentReaction = async (commentId) => {
    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (!authUser) return;
    const current = commentReactions[commentId] || { count: 0, userReacted: false };
    if (current.userReacted) {
      await supabase.from("comment_reactions").delete()
        .eq("comment_id", commentId).eq("user_id", authUser.id).eq("emoji", "❤️");
      setCommentReactions(prev => ({ ...prev, [commentId]: { count: Math.max(0, (prev[commentId]?.count || 1) - 1), userReacted: false } }));
    } else {
      await supabase.from("comment_reactions").insert({ comment_id: commentId, user_id: authUser.id, emoji: "❤️" });
      setCommentReactions(prev => ({ ...prev, [commentId]: { count: (prev[commentId]?.count || 0) + 1, userReacted: true } }));
    }
  };

  useEffect(() => {
    if (post.id && post.id.includes('-')) loadComments();
  }, [post.id]);

  const toggleComments = () => {
    if (!showComments && liveComments === null) loadComments();
    setShowComments(s => !s);
  };

  const [commentGameNames, setCommentGameNames] = useState({});

  const resolveCommentGameNames = async (comments) => {
    const ids = [...new Set(comments.filter(c => c.game_tag).map(c => c.game_tag))];
    if (ids.length === 0) return;
    const { data } = await supabase.from("games").select("id, name").in("id", ids);
    if (data) {
      const map = {};
      data.forEach(g => { map[g.id] = g.name; });
      setCommentGameNames(prev => ({ ...prev, ...map }));
    }
  };

  const [commentDropdownPos, setCommentDropdownPos] = useState(null);
  const [editDropdownPos, setEditDropdownPos] = useState(null);
  const commentCursorRef = useRef(null);
  const [commentMentionResults, setCommentMentionResults] = useState([]);
  const [commentMentionIndex, setCommentMentionIndex] = useState(0);
  const [commentTaggedUsers, setCommentTaggedUsers] = useState([]);
  const [commentTaggedGame, setCommentTaggedGame] = useState(null);
  const [commentTaggedGameName, setCommentTaggedGameName] = useState(null);

  const addCommentGameFromIGDB = async (game) => {
    const { data, error } = await supabase.from("games").upsert({
      name: game.name, igdb_id: game.igdb_id, cover_url: game.cover_url, genre: game.genre,
    }, { onConflict: "igdb_id" }).select("id, name").single();
    if (error) { console.error("[addCommentGameFromIGDB]", error); return null; }
    return data;
  };

  // Find the current @mention being typed — works anywhere in the string
  const getActiveMention = (val, cursorPos) => {
    const textToCursor = val.slice(0, cursorPos);
    const match = textToCursor.match(/@([^@]*)$/);
    if (!match) return null;
    const query = match[1].trim();
    return query.length >= 2 ? query : null;
  };

  const handleCommentTextChange = async (e) => {
    const val = e.target.value;
    const cursorPos = e.target.selectionStart;
    commentCursorRef.current = cursorPos;
    setCommentText(val);
    const q = getActiveMention(val, cursorPos);
    if (q) {
      const rect = e.target.getBoundingClientRect();
      setCommentDropdownPos({ top: rect.bottom + window.scrollY + 4, left: rect.left + window.scrollX, width: rect.width });
      const [playersRes, npcsRes, gamesRes, igdbRes] = await Promise.allSettled([
        supabase.from("profiles").select("id, username, handle, avatar_initials").or(`username.ilike.%${q}%,handle.ilike.%${q}%`).limit(3),
        supabase.from("npcs").select("id, name, handle, avatar_initials").or(`name.ilike.%${q}%,handle.ilike.%${q}%`).eq("is_active", true).limit(2),
        supabase.from("games").select("id, name").ilike("name", `%${q}%`).limit(5),
        fetch("/api/igdb", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q }) }).then(r => r.json()).catch(() => ({ games: [] })),
      ]);
      const players = (playersRes.status === "fulfilled" ? (playersRes.value.data || []) : []).map(p => ({ ...p, _type: "player" }));
      const npcs = (npcsRes.status === "fulfilled" ? (npcsRes.value.data || []) : []).map(n => ({ ...n, _type: "npc" }));
      const localGames = (gamesRes.status === "fulfilled" ? (gamesRes.value.data || []) : []).map(g => ({ ...g, _type: "game", handle: g.name }));
      const igdbGames = igdbRes.status === "fulfilled" ? (igdbRes.value.games || []) : [];
      const localNames = new Set(localGames.map(g => g.name.toLowerCase()));
      const newFromIGDB = igdbGames.filter(g => !localNames.has(g.name.toLowerCase())).map(g => ({ ...g, _type: "game", _fromIGDB: true, handle: g.name }));
      setCommentMentionResults([...players, ...npcs, ...localGames, ...newFromIGDB].slice(0, 8));
    } else {
      setCommentMentionResults([]);
      setCommentDropdownPos(null);
    }
  };

  const selectCommentMention = async (item) => {
    const textarea = commentInputRef.current;
    const cursorPos = commentCursorRef.current ?? commentText.length;
    const textToCursor = commentText.slice(0, cursorPos);
    const atIdx = textToCursor.lastIndexOf("@");
    const beforeAt = commentText.slice(0, atIdx);
    const afterCursor = commentText.slice(cursorPos);

    if (item._type === "game") {
      let gameId = item.id;
      let gameName = item.name;
      if (item._fromIGDB) {
        const inserted = await addCommentGameFromIGDB(item);
        if (!inserted) return;
        gameId = inserted.id;
        gameName = inserted.name;
      }
      const insertion = "@" + gameName + " ";
      setCommentText(beforeAt + insertion + afterCursor);
      setCommentTaggedGame(gameId);
      setCommentTaggedGameName(gameName);
      setCommentMentionResults([]);
      setCommentDropdownPos(null);
      setTimeout(() => {
        if (textarea) { const pos = (beforeAt + insertion).length; textarea.setSelectionRange(pos, pos); textarea.focus(); }
      }, 0);
      return;
    }
    const displayName = item._type === "npc"
      ? (item.handle?.replace("@", "") || item.name)
      : (item.handle?.replace("@", "") || item.username);
    const insertion = "@" + displayName + " ";
    setCommentText(beforeAt + insertion + afterCursor);
    setCommentTaggedUsers(prev => {
      if (prev.find(u => u.id === item.id)) return prev;
      return [...prev, { id: item.id, handle: item.handle || `@${displayName}`, name: item.name || item.username, type: item._type === "npc" ? "npc" : "user" }];
    });
    setCommentMentionResults([]);
    setCommentDropdownPos(null);
    setTimeout(() => {
      if (textarea) { const pos = (beforeAt + insertion).length; textarea.setSelectionRange(pos, pos); textarea.focus(); }
    }, 0);
  };

  const submitComment = async () => {
    if (isGuest) { onSignIn?.("Join the conversation and comment on posts."); return; }
    if (!commentText.trim() || submittingComment) return;
    setSubmittingComment(true);
    const { data: { user: authUser } } = await supabase.auth.getUser();
    const commentUrls = commentText.match(/https?:\/\/[^\s<>"]+/gi);
    const { data, error } = await supabase.from("comments").insert({
      post_id: post.id,
      user_id: authUser.id,
      content: commentText.trim(),
      reply_to_comment_id: replyTo?.id || null,
      tagged_users: commentTaggedUsers.length > 0 ? commentTaggedUsers : [],
      link_url: commentLinkPreview?.url || commentUrls?.[0] || null,
      game_tag: commentTaggedGame || null,
    }).select("*, profiles(username, handle, avatar_initials, is_founding, active_ring, avatar_config)").single();
    if (!error && data) {
      if (post.id && post.id.includes('-')) {
        await supabase.from("posts").update({ comment_count: (localPost.comment_count || 0) + (liveComments?.length || 0) + 1 }).eq("id", post.id);
        setLocalPost(p => ({ ...p, comment_count: (p.comment_count || 0) + 1 }));
      }
      const postGameId = post.game_tag || post.gameId;
      if (postGameId && postGameId.includes('-') && authUser) logChartEvent(postGameId, 'comment', authUser.id);
      if (commentTaggedGame && commentTaggedGame !== postGameId && authUser) {
        logChartEvent(commentTaggedGame, 'comment', authUser.id);
        if (postGameId && postGameId.includes('-')) {
          supabase.from("game_cooccurrences").insert({
            game_a_id: postGameId,
            game_b_id: commentTaggedGame,
            post_id: post.id,
            user_id: authUser.id,
          });
        }
      }
      if (localPost.user.isNPC) {
        await supabase.rpc("increment_quest_progress", { p_user_id: authUser.id, p_trigger: "npc_replied" });
        onQuestTrigger?.();
      }
      if (!localPost.user.isNPC && post.user_id && post.user_id !== authUser.id) {
        await supabase.rpc("increment_quest_progress", { p_user_id: post.user_id, p_trigger: "comment_received" });
        onQuestTrigger?.();
      }
      if (commentTaggedGame && commentTaggedGameName) {
        setCommentGameNames(prev => ({ ...prev, [commentTaggedGame]: commentTaggedGameName }));
      }
      setLiveComments(prev => [...(prev || []), { ...data, game_tag: commentTaggedGame }]);
      setCommentText("");
      setCommentTaggedUsers([]);
      setCommentTaggedGame(null);
      setCommentTaggedGameName(null);
      setReplyTo(null);
      setCommentLinkPreview(null);
      setCommentLinkWarning(null);
      setLocalPost(p => ({ ...p, commentList: [...p.commentList, data] }));
    }
    setSubmittingComment(false);
  };

  if (localPost.deleted || localPost.hidden) return null;
return (
    <PixelCornerBox
      size="lg"
      bg={C.surface}
      bgStyle={localPost.user.isNPC ? "color-mix(in srgb, " + C.gold + " 4%, " + C.bg + ")" : null}
      borderColor={localPost.user.isNPC ? C.goldBorder : C.border}
      style={{ marginBottom: 12, position: "relative" }}>
      {/* Main post body */}
      <div style={{ display: "flex", gap: 0 }}>

        {/* Avatar column */}
        <div style={{ padding: "16px 0 16px 16px", flexShrink: 0, cursor: "pointer" }}
          onClick={() => {
            if (localPost.user.isNPC) {
              if (localPost.npc_id) { setCurrentNPC(localPost.npc_id); setActivePage("npc"); window.history.pushState({ page: "npc", npcId: localPost.npc_id }, "", `/npc/${localPost.npc_id}`); }
              else { const npc = Object.values(NPCS).find(n => n.handle === localPost.user.handle); if (npc) { setCurrentNPC(npc.id); setActivePage("npc"); window.history.pushState({ page: "npc", npcId: npc.id }, "", `/npc/${npc.id}`); } }
            } else if (localPost.user_id) { setCurrentPlayer(localPost.user_id); setActivePage("player"); window.history.pushState({ page: "player", playerId: localPost.user_id }, "", `/player/${localPost.user.handle?.replace("@", "") || localPost.user_id}`); }
          }}>
          <Avatar initials={localPost.user.avatar} size={64} status={localPost.user.status} isNPC={localPost.user.isNPC} founding={!localPost.user.isNPC && localPost.user.isFounding} ring={!localPost.user.isNPC ? localPost.user.activeRing : null} avatarConfig={localPost.user.avatarConfig} />
        </div>

        {/* Content column */}
        <div style={{ flex: 1, padding: "16px 16px 0 12px", minWidth: 0 }}>
          {/* Name + handle + timestamp row */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 14, cursor: "pointer", color: localPost.user.isNPC ? C.gold : C.text }}
              onClick={() => {
                if (localPost.user.isNPC) {
                  if (localPost.npc_id) { setCurrentNPC(localPost.npc_id); setActivePage("npc"); window.history.pushState({ page: "npc", npcId: localPost.npc_id }, "", `/npc/${localPost.npc_id}`); }
                  else { const npc = Object.values(NPCS).find(n => n.handle === localPost.user.handle); if (npc) { setCurrentNPC(npc.id); setActivePage("npc"); window.history.pushState({ page: "npc", npcId: npc.id }, "", `/npc/${npc.id}`); } }
                } else if (localPost.user_id) { setCurrentPlayer(localPost.user_id); setActivePage("player"); window.history.pushState({ page: "player", playerId: localPost.user_id }, "", `/player/${localPost.user.handle?.replace("@", "") || localPost.user_id}`); }
              }}
            >{localPost.user.name}</span>
            {localPost.user.isNPC && <NPCBadge />}
            {!localPost.user.isNPC && currentUser && post.user_id !== currentUser.id && similarity !== null && (
              <span style={{ background: similarity > 0 ? C.accentGlow : C.surfaceRaised, border: "1px solid " + (similarity > 0 ? C.accentDim : C.border), borderRadius: 6, padding: "1px 7px", fontSize: 10, fontWeight: 700, color: similarity > 0 ? C.accentSoft : C.textDim, flexShrink: 0 }}>
                {similarity > 0 ? similarity + " games in common" : "no games in common"}
              </span>
            )}
            <span style={{ color: C.textDim, fontSize: 12 }}>·</span>
            <span style={{ color: C.textDim, fontSize: 12 }}>{localPost.time}</span>
            {(localPost.game || localPost.game_tag) && (() => {
              const gameId = localPost.gameId || localPost.game_tag;
              const displayName = taggedGameName || localPost.game;
              if (!displayName && !gameId) return null;
              return (
                <span
                  onClick={e => { e.stopPropagation(); if (gameId) { setCurrentGame(gameId); setActivePage("game"); window.history.pushState({ page: "game", gameId }, "", `/game/${gameId}`); } }}
                  style={{ background: C.accentGlow, border: "1px solid " + C.accentDim, borderRadius: 6, padding: "2px 8px", fontSize: 11, color: C.accentSoft, fontWeight: 600, cursor: gameId ? "pointer" : "default" }}>
                  {displayName || "Game"}
                </span>
              );
            })()}
            {/* Post menu — own posts only. Admin handling other people's
                content goes through Report → Confirm like everyone else,
                not a bypass that skips tier/reasoning/notice entirely. */}
            {currentUser && localPost.user_id === currentUser.id && (
              <div style={{ marginLeft: "auto", position: "relative" }}>
                <button onClick={() => setShowPostMenu(v => !v)} style={{ background: "none", border: "none", color: C.textDim, fontSize: 16, cursor: "pointer", padding: "0 4px", lineHeight: 1 }}>⋯</button>
                {showPostMenu && (
                  <div style={{ position: "absolute", right: 0, top: "100%", background: C.surface, border: "1px solid " + C.border, borderRadius: 10, overflow: "hidden", zIndex: 100, minWidth: 120, boxShadow: "0 4px 20px rgba(0,0,0,0.4)" }}>
                    <button onClick={() => { setEditing(true); setShowPostMenu(false); }} style={{ display: "block", width: "100%", background: "none", border: "none", padding: "10px 16px", color: C.text, fontSize: 13, cursor: "pointer", textAlign: "left" }}>Edit</button>
                    <button onClick={() => { deletePost(); setShowPostMenu(false); }} style={{ display: "block", width: "100%", background: "none", border: "none", padding: "10px 16px", color: "#ef4444", fontSize: 13, cursor: "pointer", textAlign: "left" }}>Delete</button>
                  </div>
                )}
              </div>
            )}
            {!localPost.user.isNPC && currentUser && localPost.user_id !== currentUser.id && (
              <div style={{ marginLeft: "auto" }}>
                <ModerationMenu
                  targetType="post"
                  targetId={localPost.id}
                  targetUserId={localPost.user_id}
                  targetUsername={localPost.user?.name}
                  currentUserId={currentUser.id}
                  onHidden={() => setLocalPost(p => ({ ...p, hidden: true }))}
                  onBlocked={(blockedUserId) => { setLocalPost(p => ({ ...p, hidden: true })); onUserBlocked?.(blockedUserId); }}
                />
              </div>
            )}
          </div>

          {/* Post content */}
          {editing ? (
            <div style={{ marginBottom: 12 }}>
              <textarea value={editText} onChange={e => setEditText(e.target.value)}
                style={{ width: "100%", background: C.surfaceRaised, border: "1px solid " + C.accentDim, borderRadius: 8, padding: "8px 12px", color: C.text, fontSize: 13, outline: "none", resize: "none", minHeight: 72, boxSizing: "border-box", fontFamily: "inherit" }} />
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <button onClick={saveEdit} style={{ background: C.accent, border: "none", borderRadius: 7, padding: "6px 14px", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>Save</button>
                <button onClick={() => setEditing(false)} style={{ background: "transparent", border: "1px solid " + C.border, borderRadius: 7, padding: "6px 14px", color: C.textMuted, fontSize: 12, cursor: "pointer" }}>Cancel</button>
              </div>
            </div>
          ) : (
            <p style={{ color: C.text, fontSize: 14, lineHeight: 1.6, margin: "0 0 12px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {renderPostContent(localPost.content, localPost.tagged_users, setCurrentPlayer, setCurrentNPC, setActivePage)}
            </p>
          )}

          {/* Link preview */}
          {localPost.link_url && onExit && (
            <div style={{ marginBottom: 12 }}>
              <LinkPreviewCard preview={{ url: localPost.link_url, title: localPost.link_title, description: localPost.link_description, image: localPost.link_image, domain: localPost.link_domain }} onExit={onExit} />
            </div>
          )}

          {/* Action row */}
          <div style={{ display: "flex", alignItems: "center", gap: 16, paddingBottom: 12 }}>
            <button onClick={toggleLike}
              onMouseEnter={e => { if (!localPost.liked) e.currentTarget.style.color = C.accent; }}
              onMouseLeave={e => { if (!localPost.liked) e.currentTarget.style.color = C.textDim; }}
              style={{ background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: 5, color: localPost.liked ? C.gold : C.textDim, fontSize: 13, padding: 0 }}>
              <Icon name={localPost.liked ? "liked" : "unliked"} size={18} color={localPost.liked ? C.gold : "currentColor"} />
              <span>{localPost.likes || 0}</span>
            </button>
            <button onClick={toggleComments}
              onMouseEnter={e => e.currentTarget.style.color = C.accent}
              onMouseLeave={e => e.currentTarget.style.color = C.textDim}
              style={{ background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: 5, color: C.textDim, fontSize: 13, padding: 0 }}>
              <Icon name="comment" size={18} color="currentColor" />
              <span>{localPost.comment_count || 0}</span>
            </button>
            <SharePostButton post={localPost} currentUser={currentUser} taggedGameName={taggedGameName} />
          </div>
        </div>
      </div>

      {/* Comments section */}
      {showComments && (
        <div style={{ borderTop: "1px solid " + C.border, padding: "12px 16px" }}>
          {(liveComments || []).map(comment => {
            const isNPCComment = !!comment.npc_id;
            const author = isNPCComment ? comment.npcs : comment.profiles;
            const authorName = isNPCComment ? (author?.name || "NPC") : (author?.username || "Unknown");
            const authorHandle = author?.handle || "";
            const authorInitials = isNPCComment ? (author?.avatar_initials || "?") : (author?.avatar_initials || "?");
            const parentComment = comment.reply_to_comment_id
              ? (liveComments || []).find(c => c.id === comment.reply_to_comment_id)
              : null;
            const parentName = parentComment
              ? (parentComment.npc_id ? (parentComment.npcs?.name || "someone") : (parentComment.profiles?.username || "someone"))
              : null;
            const goToCommentAuthor = () => {
              if (isNPCComment && comment.npc_id) {
                setCurrentNPC(comment.npc_id);
                setActivePage("npc");
                window.history.pushState({ page: "npc", npcId: comment.npc_id }, "", "/npc/" + comment.npc_id);
              } else if (comment.user_id) {
                setCurrentPlayer(comment.user_id);
                setActivePage("player");
                window.history.pushState({ page: "player", playerId: comment.user_id }, "", "/player/" + (comment.profiles?.handle?.replace("@","") || comment.user_id));
              }
            };
            return (
              <div key={comment.id} style={{ display: "flex", gap: 10, marginBottom: 14 }}>
                <div style={{ flexShrink: 0, cursor: "pointer" }} onClick={goToCommentAuthor}>
                  <Avatar initials={authorInitials} size={32} isNPC={isNPCComment} founding={!isNPCComment && author?.is_founding} ring={!isNPCComment ? author?.active_ring : null} avatarConfig={!isNPCComment ? author?.avatar_config : null} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 3 }}>
                    <span style={{ fontWeight: 700, fontSize: 13, color: isNPCComment ? C.gold : C.text, cursor: "pointer" }}
                      onClick={goToCommentAuthor}>
                      {authorName}
                    </span>
                    <span style={{ color: C.textDim, fontSize: 11 }}>{authorHandle}</span>
                    <span style={{ color: C.textDim, fontSize: 11 }}>· {timeAgo(comment.created_at)}</span>
                    {comment.game_tag && commentGameNames[comment.game_tag] && (
                      <span onClick={() => { setCurrentGame(comment.game_tag); setActivePage("game"); window.history.pushState({ page: "game", gameId: comment.game_tag }, "", `/game/${comment.game_tag}`); }} style={{ background: C.accentGlow, border: "1px solid " + C.accentDim, borderRadius: 5, padding: "1px 6px", fontSize: 10, color: C.accentSoft, fontWeight: 600, cursor: "pointer" }}>
                        {commentGameNames[comment.game_tag]}
                      </span>
                    )}
                  </div>
                  {parentName && (
                    <div style={{ color: C.textDim, fontSize: 11, marginBottom: 3 }}>↩ replying to {parentName}</div>
                  )}
                  <p style={{ color: C.text, fontSize: 13, lineHeight: 1.55, margin: "0 0 6px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {renderPostContent(comment.content, comment.tagged_users, setCurrentPlayer, setCurrentNPC, setActivePage)}
                  </p>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <button onClick={() => toggleCommentReaction(comment.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: commentReactions[comment.id]?.userReacted ? "#ef4444" : C.textDim, fontSize: 12, padding: 0, display: "flex", alignItems: "center", gap: 4 }}>
                      {commentReactions[comment.id]?.userReacted ? "❤️" : "🤍"} {commentReactions[comment.id]?.count || 0}
                    </button>
                    {/* onCommentReply lets a host (NPC Studio) own the reply flow even when
                        the card is readOnly. Without it, behavior is unchanged. */}
                    {((!readOnly && currentUser) || onCommentReply) && (
                      <button onClick={() => {
                        if (onCommentReply) onCommentReply({ id: comment.id, name: authorName, userId: comment.user_id });
                        else setReplyTo({ id: comment.id, name: authorName });
                      }}
                        style={{ background: "none", border: "none", cursor: "pointer", color: C.textDim, fontSize: 12, padding: 0 }}>
                        Reply
                      </button>
                    )}
                    {currentUser && comment.user_id === currentUser.id && (
                      <button onClick={() => {
                        setEditingComment({ id: comment.id, text: comment.content, game_tag: comment.game_tag || null });
                        setEditTaggedGame(comment.game_tag || null);
                        setEditTaggedGameName(comment.game_tag ? commentGameNames[comment.game_tag] : null);
                        setEditMentionResults([]);
                      }}
                        style={{ background: "none", border: "none", cursor: "pointer", color: C.textDim, fontSize: 12, padding: 0 }}>
                        Edit
                      </button>
                    )}
                    {currentUser && comment.user_id === currentUser.id && (
                      <button onClick={() => deleteComment(comment.id)}
                        style={{ background: "none", border: "none", cursor: "pointer", color: C.textDim, fontSize: 12, padding: 0 }}>
                        Delete
                      </button>
                    )}
                    {currentUser && comment.user_id !== currentUser.id && !comment.npc_id && (
                      <ModerationMenu
                        targetType="comment"
                        targetId={comment.id}
                        targetUserId={comment.user_id}
                        targetUsername={authorName}
                        currentUserId={currentUser.id}
                        onHidden={() => setLiveComments(prev => (prev || []).filter(c => c.id !== comment.id))}
                        onBlocked={(blockedUserId) => {
                          setLiveComments(prev => (prev || []).filter(c => c.id !== comment.id));
                          onUserBlocked?.(blockedUserId);
                        }}
                      />
                    )}
                  </div>
                  {/* Inline edit form */}
                  {editingComment?.id === comment.id && (
                    <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                      {editTaggedGame && editTaggedGameName && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, background: C.accentGlow, border: "1px solid " + C.accentDim, borderRadius: 8, padding: "4px 10px", width: "fit-content" }}>
                          <span style={{ color: C.accentSoft, fontSize: 12, fontWeight: 600 }}>{editTaggedGameName}</span>
                          <button onClick={() => { setEditTaggedGame(null); setEditTaggedGameName(null); }} style={{ background: "none", border: "none", color: C.textDim, fontSize: 13, cursor: "pointer", lineHeight: 1 }}>×</button>
                        </div>
                      )}
                      <div style={{ position: "relative" }}>
                        <textarea
                          value={editingComment.text}
                          onChange={e => { editCursorRef.current = e.target.selectionStart; handleEditTextChange(e); const rect = e.target.getBoundingClientRect(); setEditDropdownPos({ top: rect.bottom + window.scrollY + 4, left: rect.left + window.scrollX, width: rect.width }); }}
                          autoFocus
                          rows={3}
                          style={{ width: "100%", background: C.surfaceRaised, border: "1px solid " + C.accentDim, borderRadius: 8, padding: "8px 10px", color: C.text, fontSize: 13, resize: "vertical", outline: "none", boxSizing: "border-box", fontFamily: "inherit" }}
                          onKeyDown={e => {
                            if (editMentionResults.length > 0) {
                              if (e.key === "ArrowDown") { e.preventDefault(); setEditMentionIndex(i => Math.min(i+1, editMentionResults.length-1)); return; }
                              if (e.key === "ArrowUp") { e.preventDefault(); setEditMentionIndex(i => Math.max(i-1, 0)); return; }
                              if (e.key === "Enter") { e.preventDefault(); selectEditMention(editMentionResults[editMentionIndex]); return; }
                              if (e.key === "Escape") { setEditMentionResults([]); setEditDropdownPos(null); return; }
                            }
                          }}
                        />
                        {editMentionResults.length > 0 && editDropdownPos && ReactDOM.createPortal(
                          <div style={{ position: "absolute", top: editDropdownPos.top, left: editDropdownPos.left, width: editDropdownPos.width, background: C.surface, border: "1px solid " + C.border, borderRadius: 10, overflow: "hidden", zIndex: 9999, boxShadow: "0 4px 20px rgba(0,0,0,0.5)" }}>
                            {editMentionResults.map((item, i) => (
                              <div key={item.id} onMouseDown={() => selectEditMention(item)}
                                style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", cursor: "pointer", background: i === editMentionIndex ? C.surfaceHover : "transparent", borderBottom: i < editMentionResults.length - 1 ? "1px solid " + C.border : "none" }}
                                onMouseEnter={() => setEditMentionIndex(i)}>
                                <div style={{ width: 26, height: 26, borderRadius: item._type === "game" ? 6 : "50%", background: item._type === "game" ? C.accent + "22" : C.accent + "33", border: "1px solid " + C.accentDim, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, color: C.accent, flexShrink: 0 }}>
                                  {item._type === "game" ? "G" : (item.avatar_initials || (item.username || "?").slice(0,2)).toUpperCase()}
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, fontSize: 12, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name || item.username}</div>
                                  <div style={{ color: C.textDim, fontSize: 10 }}>{item._type === "game" ? "Game" : item.handle}</div>
                                </div>
                                <span style={{ color: item._type === "game" ? C.accentSoft : C.accent, fontSize: 10, fontWeight: 600, flexShrink: 0 }}>{item._type === "game" ? "Game" : "Player"}</span>
                              </div>
                            ))}
                          </div>,
                          document.body
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button onClick={saveCommentEdit}
                          style={{ background: C.accent, border: "none", borderRadius: 7, padding: "6px 14px", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                          Save
                        </button>
                        <button onClick={() => { setEditingComment(null); setEditTaggedGame(null); setEditTaggedGameName(null); setEditMentionResults([]); setEditDropdownPos(null); }}
                          style={{ background: "none", border: "1px solid " + C.border, borderRadius: 7, padding: "6px 14px", color: C.textMuted, fontSize: 12, cursor: "pointer" }}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Comment composer */}
          {!readOnly && <div style={{ display: "flex", gap: 10, marginTop: 14, paddingTop: 14, borderTop: "1px solid " + C.border }}>
            {isGuest ? (
              <div onClick={() => onSignIn?.("Join the conversation and comment on posts.")}
                style={{ flex: 1, background: C.surfaceRaised, border: "1px solid " + C.border, borderRadius: 8, padding: "8px 14px", color: C.textDim, fontSize: 13, cursor: "pointer" }}>
                Sign in to join the conversation...
              </div>
            ) : currentUser ? (
              <div style={{ flex: 1 }}>
                {replyTo && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6, background: C.accentGlow, border: "1px solid " + C.accentDim, borderRadius: 8, padding: "5px 10px" }}>
                    <span style={{ color: C.accentSoft, fontSize: 12 }}>↩ Replying to <strong>{replyTo.name}</strong></span>
                    <button onClick={() => setReplyTo(null)} style={{ background: "none", border: "none", color: C.textDim, fontSize: 14, cursor: "pointer", marginLeft: "auto", lineHeight: 1 }}>×</button>
                  </div>
                )}
                {commentTaggedGame && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                    <span style={{ background: C.accentGlow, border: "1px solid " + C.accentDim, borderRadius: 6, padding: "3px 8px", color: C.accentSoft, fontSize: 11, fontWeight: 700 }}>
                      {commentTaggedGameName}
                    </span>
                    <button onClick={() => { setCommentTaggedGame(null); setCommentTaggedGameName(null); }} style={{ background: "none", border: "none", color: C.textDim, fontSize: 13, cursor: "pointer", lineHeight: 1 }}>×</button>
                  </div>
                )}
                <div style={{ display: "flex", gap: 10, position: "relative" }}>
                  <Avatar initials={currentUser?.avatar || "GL"} size={32} founding={currentUser?.isFounding} ring={currentUser?.activeRing} avatarConfig={currentUser?.avatarConfig} />
                  <div style={{ flex: 1, position: "relative" }}>
                    <textarea
                      ref={commentInputRef}
                      value={commentText}
                      onChange={e => {
                        handleCommentTextChange(e);
                        e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px";
                        const urls = e.target.value.match(/https?:\/\/[^\s<>"]+/gi);
                        const firstUrl = urls?.[0];
                        if (firstUrl) {
                          if (commentLinkDebounce) clearTimeout(commentLinkDebounce);
                          commentLinkDebounce = setTimeout(async () => {
                            setCommentLinkLoading(true);
                            try {
                              const res = await fetch("/api/link-preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: firstUrl }) });
                              const data = await res.json();
                              if (!data.allowed) { setCommentLinkPreview(null); setCommentLinkWarning(data.domain || "this domain"); }
                              else { setCommentLinkPreview(data); setCommentLinkWarning(null); }
                            } catch { setCommentLinkPreview(null); }
                            setCommentLinkLoading(false);
                          }, 600);
                        } else { setCommentLinkPreview(null); setCommentLinkWarning(null); }
                      }}
                      onKeyDown={e => {
                        if (commentMentionResults.length > 0) {
                          if (e.key === "ArrowDown") { e.preventDefault(); setCommentMentionIndex(i => Math.min(i+1, commentMentionResults.length-1)); return; }
                          if (e.key === "ArrowUp") { e.preventDefault(); setCommentMentionIndex(i => Math.max(i-1, 0)); return; }
                          if (e.key === "Enter") { e.preventDefault(); selectCommentMention(commentMentionResults[commentMentionIndex]); return; }
                          if (e.key === "Escape") { setCommentMentionResults([]); return; }
                        }
                        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitComment(); }
                      }}
                      placeholder={replyTo ? `Reply to ${replyTo.name}…` : "Write a comment… (@ to mention a player or game)"}
                      rows={1}
                      style={{ width: "100%", background: C.surfaceRaised, border: "1px solid " + C.border, borderRadius: 8, padding: "8px 14px", color: C.text, fontSize: 13, outline: "none", boxSizing: "border-box", resize: "none", overflow: "hidden", lineHeight: 1.5, fontFamily: "inherit" }}
                    />
                    {commentMentionResults.length > 0 && commentDropdownPos && ReactDOM.createPortal(
                      <div style={{ position: "absolute", top: commentDropdownPos.top, left: commentDropdownPos.left, width: commentDropdownPos.width, background: C.surface, border: "1px solid " + C.border, borderRadius: 10, overflow: "hidden", zIndex: 9999, boxShadow: "0 4px 20px rgba(0,0,0,0.5)" }}>
                        {commentMentionResults.map((item, i) => (
                          <div key={item.id} onMouseDown={() => selectCommentMention(item)}
                            style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", cursor: "pointer", background: i === commentMentionIndex ? C.surfaceHover : "transparent", borderBottom: i < commentMentionResults.length - 1 ? "1px solid " + C.border : "none" }}
                            onMouseEnter={() => setCommentMentionIndex(i)}>
                            <div style={{ width: 26, height: 26, borderRadius: item._type === "game" ? 6 : "50%", background: item._type === "npc" ? C.goldGlow : item._type === "game" ? C.accent + "22" : C.accent + "33", border: "1px solid " + (item._type === "npc" ? C.goldBorder : C.accentDim), display: "flex", alignItems: "center", justifyContent: "center", fontSize: item._type === "game" ? 12 : 10, fontWeight: 700, color: item._type === "npc" ? C.gold : C.accent, flexShrink: 0 }}>
                              {item._type === "game" ? "G" : (item.avatar_initials || (item.username || item.name || "?").slice(0,2)).toUpperCase()}
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 12, color: item._type === "npc" ? C.gold : C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name || item.username}</div>
                              <div style={{ color: C.textDim, fontSize: 10 }}>{item._type === "game" ? "Game" : item.handle}</div>
                            </div>
                            <span style={{ color: item._type === "npc" ? C.gold : item._type === "game" ? C.accentSoft : C.accent, fontSize: 10, fontWeight: 600, flexShrink: 0 }}>{item._type === "npc" ? "NPC" : item._type === "game" ? "Game" : "Player"}</span>
                          </div>
                        ))}
                      </div>,
                      document.body
                    )}
                  </div>
                  <button onClick={submitComment} disabled={submittingComment || !commentText.trim()} style={{ background: commentText.trim() ? C.accent : C.surfaceRaised, border: "none", borderRadius: 8, padding: "8px 14px", color: commentText.trim() ? "#fff" : C.textDim, fontSize: 13, fontWeight: 700, cursor: "pointer", flexShrink: 0, alignSelf: "flex-start" }}>
                    {submittingComment ? "…" : "Reply"}
                  </button>
                </div>
                {commentLinkWarning && (
                  <div style={{ marginTop: 6, background: "#ef444418", border: "1px solid #ef444444", borderRadius: 8, padding: "6px 10px", display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 12 }}>🚫</span>
                    <span style={{ color: "#ef4444", fontSize: 11 }}><strong>{commentLinkWarning}</strong> isn't on our allowed list.</span>
                  </div>
                )}
                {commentLinkLoading && <div style={{ marginTop: 6, color: C.textDim, fontSize: 11 }}>Fetching preview…</div>}
                {commentLinkPreview && !commentLinkLoading && onExit && (
                  <LinkPreviewCard preview={commentLinkPreview} onExit={onExit} />
                )}
              </div>
            ) : null}
          </div>}
        </div>
      )}
    </PixelCornerBox>
  );
}

export { FeedPostCard, renderPostContent };
export default FeedPostCard;