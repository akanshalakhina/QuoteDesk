package app.quotedesk.owner;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import org.json.*;
import java.text.NumberFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/** Native owner workspace. Prices, invoice numbers and payment state always come from QuoteDesk. */
public final class MainActivity extends Activity {
    private static final int NAVY=0xff102c43, BLUE=0xff2056ce, INK=0xff122940, MUTED=0xff52677d,
            BG=0xfff1f6fa, LINE=0xffd9e5ef, WHITE=Color.WHITE, TEAL=0xff067361, AMBER=0xff9b4a03;
    private static final int FILL=ViewGroup.LayoutParams.MATCH_PARENT, WRAP=ViewGroup.LayoutParams.WRAP_CONTENT;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler timer = new Handler(Looper.getMainLooper());
    private OwnerApi api;
    private LinearLayout root, page;
    private ProgressBar busy;
    private ScrollView scroll;
    private boolean working, signedIn, visible;
    private int generation;
    private long away;
    private Runnable goBack;
    private AlertDialog dialog;
    private JSONObject overview = new JSONObject();
    private JSONArray catalog = new JSONArray();
    private JSONObject detail, activeQr;
    private ImageView codeImage;
    private TextView expiry;
    private String currentFilter = "All";
    private String query = "";

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        root = stack(false);
        root.setBackgroundColor(BG);
        setContentView(root);
        root.setSaveFromParentEnabled(false);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() |
                        WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
            root.post(() -> {
                android.view.WindowInsetsController bars = getWindow().getInsetsController();
                if (bars!=null) {
                    int light=android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                            android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    bars.setSystemBarsAppearance(light,light);
                }
            });
        }
        try {
            api = new OwnerApi(getAssets().open("link.json"));
            login(false, "");
        } catch (Exception e) {
            screen("QuoteDesk", null, null);
            text(page,"This build is not paired. Ask your administrator to renew the owner link.",17,INK,true);
        }
    }
    @Override protected void onResume() {
        super.onResume();
        visible=true;
        if (signedIn && away!=0 && SystemClock.elapsedRealtime()-away>120000) {
            endSession();
        } else if (activeQr!=null) {
            timer.removeCallbacksAndMessages(null);
            tick();
            checkQr();
        }
        away=0;
    }
    @Override protected void onPause() {
        visible=false;
        away=SystemClock.elapsedRealtime();
        if (codeImage!=null) codeImage.setVisibility(View.INVISIBLE);
        super.onPause();
    }
    @Override protected void onDestroy() {
        generation++;
        if (dialog!=null) dialog.dismiss();
        timer.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        super.onDestroy();
    }
    @Override public void onBackPressed() {
        if (working) return;
        if (goBack!=null) goBack.run();
        else moveTaskToBack(true);
    }
    private int dp(int n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private LinearLayout stack(boolean horizontal) {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(horizontal ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        if (horizontal) panel.setGravity(Gravity.CENTER_VERTICAL);
        return panel;
    }
    private LinearLayout group(LinearLayout parent, boolean across) {
        LinearLayout panel=stack(across);
        parent.addView(panel,new LinearLayout.LayoutParams(FILL,WRAP));
        return panel;
    }
    private GradientDrawable shape(int fill, int stroke, int radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setStroke(dp(1),stroke);
        drawable.setCornerRadius(dp(radius));
        return drawable;
    }
    private LinearLayout card(LinearLayout parent) {
        LinearLayout panel=stack(false);
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(FILL,WRAP);
        lp.setMargins(0,dp(6),0,dp(6));
        panel.setBackground(shape(WHITE,LINE,16));
        panel.setPadding(dp(15),dp(12),dp(15),dp(12));
        parent.addView(panel,lp);
        return panel;
    }
    private void stretch(View v) { v.setLayoutParams(new LinearLayout.LayoutParams(0,WRAP,1f)); }
    private TextView text(LinearLayout parent,String s,int size,int color,boolean bold) {
        TextView label = new TextView(this);
        label.setText(s);
        label.setTextColor(color);
        label.setTextSize(size);
        label.setTypeface(Typeface.create("sans-serif",bold ? Typeface.BOLD : Typeface.NORMAL));
        label.setPadding(0,dp(4),0,dp(4));
        label.setLineSpacing(0,1.1f);
        parent.addView(label,new LinearLayout.LayoutParams(parent.getOrientation()==LinearLayout.HORIZONTAL? WRAP:FILL,WRAP));
        return label;
    }
    private void note(LinearLayout where,String s) { if (!s.isEmpty()) text(where,s,13,MUTED,false); }
    private void section(String label) {
        TextView v=text(page,label.toUpperCase(Locale.ROOT),12,MUTED,true);
        v.setLetterSpacing(0.065f);
        v.setPadding(dp(3),dp(18),0,dp(5));
    }
    private void pair(LinearLayout p,String label,String value) {
        LinearLayout r=group(p,true);
        stretch(text(r,label,14,MUTED,false));
        text(r,value,14,INK,true);
    }
    private Button action(LinearLayout p, String label, boolean primary, Runnable command) {
        Button b=new Button(this);
        b.setAllCaps(false);
        b.setText(label);
        b.setTextSize(14);
        b.setTextColor(primary?WHITE:BLUE);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setBackground(shape(primary?BLUE:WHITE,primary?BLUE:LINE,11));
        b.setPadding(dp(11),dp(9),dp(11),dp(9));
        b.setMinHeight(dp(48));
        b.setMinimumWidth(dp(44));
        b.setMinWidth(dp(44));
        b.setStateListAnimator(null);
        bind(b,command);
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(p.getOrientation()==LinearLayout.HORIZONTAL?WRAP:FILL,WRAP);
        lp.setMargins(0,dp(5),0,dp(5));
        p.addView(b,lp);
        return b;
    }
    private void bind(View v,Runnable command) {
        v.setFocusable(true);
        v.setOnClickListener(x -> { if (!working) command.run(); });
    }
    private EditText field(LinearLayout parent,String title,String placeholder,int type,int limit) {
        if (!title.isEmpty()) text(parent,title,13,NAVY,true).setPadding(0,dp(11),0,dp(5));
        EditText v = new EditText(this);
        v.setSingleLine(true);
        v.setInputType(type);
        v.setHint(placeholder);
        v.setTextColor(INK);
        v.setTextSize(16);
        v.setHintTextColor(0xff677c91);
        v.setFilters(new InputFilter[]{new InputFilter.LengthFilter(limit)});
        v.setBackground(shape(WHITE,0xffc3d2e1,10));
        v.setPadding(dp(11),dp(10),dp(11),dp(10));
        v.setMinimumHeight(dp(48));
        v.setSaveEnabled(false);
        v.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        parent.addView(v,new LinearLayout.LayoutParams(FILL,WRAP));
        return v;
    }
    private void watch(EditText input, Consumer<String> onChange) {
        input.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s,int start,int count,int after) { }
            public void onTextChanged(CharSequence s,int start,int before,int count) { onChange.accept(s.toString()); }
            public void afterTextChanged(Editable s) { }
        });
    }
    private Spinner select(LinearLayout parent,String label,String... items) {
        text(parent,label,13,NAVY,true).setPadding(0,dp(12),0,0);
        Spinner spinner=new Spinner(this);
        ArrayAdapter<String> options=new ArrayAdapter<>(this,android.R.layout.simple_spinner_item,items);
        options.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinner.setAdapter(options);
        spinner.setMinimumHeight(dp(48));
        parent.addView(spinner,new LinearLayout.LayoutParams(FILL,WRAP));
        return spinner;
    }
    private void confirm(String title,String info,String yes,Runnable ok) {
        dialog = new AlertDialog.Builder(this).setTitle(title).setMessage(info)
                .setNegativeButton("Cancel",null).setPositiveButton(yes,(d,i) -> ok.run()).show();
    }
    private void warn(String s) {
        if (isFinishing() || isDestroyed()) return;
        dialog=new AlertDialog.Builder(this).setTitle("QuoteDesk").setMessage(s).setPositiveButton("OK",null).show();
    }
    private void screen(String title, Runnable back, String tab) {
        timer.removeCallbacksAndMessages(null);
        activeQr=null;
        codeImage=null;
        generation++;
        goBack=back;
        View focus=getCurrentFocus();
        if (focus!=null) getSystemService(InputMethodManager.class).hideSoftInputFromWindow(focus.getWindowToken(),0);
        root.removeAllViews();
        LinearLayout head=group(root,true);
        head.setBackgroundColor(NAVY);
        head.setPadding(dp(14),dp(7),dp(14),dp(7));
        if (back!=null) {
            Button b=action(head,"‹",false,back);
            b.setTextSize(22);
            b.setContentDescription("Back");
            b.setTextColor(WHITE);
            b.setBackgroundColor(NAVY);
        } else {
            ImageView logo=new ImageView(this);
            logo.setImageResource(R.drawable.mark);
            head.addView(logo,dp(32),dp(32));
        }
        TextView brand=text(head,title,19,WHITE,true);
        brand.setPadding(dp(10),dp(10),0,dp(10));
        stretch(brand);
        if (signedIn && tab!=null) {
            Button refresh=action(head,"Sync",false,() -> sync(tab));
            refresh.setTextColor(0xffb4eee6);
            refresh.setBackgroundColor(NAVY);
        }
        busy=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
        busy.setIndeterminate(true);
        busy.setIndeterminateTintList(ColorStateList.valueOf(BLUE));
        busy.setVisibility(working?View.VISIBLE:View.INVISIBLE);
        root.addView(busy,FILL,dp(4));
        scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        root.addView(scroll,new LinearLayout.LayoutParams(FILL,0,1f));
        page=stack(false);
        int side=Math.max(dp(14),(getResources().getDisplayMetrics().widthPixels-dp(690))/2);
        page.setPadding(side,dp(9),side,dp(25));
        scroll.addView(page,new ScrollView.LayoutParams(FILL,WRAP));
        if (tab!=null) {
            LinearLayout nav=group(root,true);
            nav.setBackgroundColor(WHITE);
            nav.setPadding(dp(6),dp(4),dp(6),dp(5));
            for (String item:new String[]{"Overview","Quotes","Ledger","+ Quote"}) {
                Button b=action(nav,item,false,() -> {
                    if ("+ Quote".equals(item)) editor(null);
                    else if ("Ledger".equals(item)) ledger();
                    else if ("Quotes".equals(item)) records();
                    else home();
                });
                b.setTextSize(13);
                b.setPadding(0,dp(9),0,dp(9));
                b.setTextColor(item.equals(tab)?BLUE:MUTED);
                b.setBackground(shape(item.equals(tab)?0xffe7efff:WHITE,WHITE,11));
                stretch(b);
            }
        }
    }
    private static String value(EditText v) { return v.getText().toString().trim(); }
    private static JSONObject object(JSONObject data,String key) {
        JSONObject val=data.optJSONObject(key);
        return val==null ? new JSONObject():val;
    }
    private static JSONArray array(JSONObject data,String key) {
        JSONArray val=data.optJSONArray(key);
        return val==null ? new JSONArray():val;
    }
    private static List<JSONObject> list(JSONArray values) {
        List<JSONObject> rows=new ArrayList<>();
        for (int i=0;i<values.length();i++) if (values.optJSONObject(i)!=null) rows.add(values.optJSONObject(i));
        return rows;
    }
    private static JSONObject map(Object... pairs) {
        JSONObject data=new JSONObject();
        try {
            for (int i=0;i<pairs.length;i+=2) data.put((String)pairs[i],pairs[i+1]);
        } catch (JSONException e) { throw new IllegalArgumentException("Invalid details"); }
        return data;
    }
    private static String inr(double amount) {
        NumberFormat f=NumberFormat.getNumberInstance(new Locale("en","IN"));
        f.setMaximumFractionDigits(2);
        return "₹"+f.format(amount);
    }
    private static String amount(JSONObject o,String key) { return inr(o.optDouble(key,0)); }
    private static String date(String s) {
        try {
            return DateTimeFormatter.ofPattern("d MMM yyyy · h:mm a",Locale.ENGLISH)
                    .withZone(ZoneId.of("Asia/Kolkata")).format(Instant.parse(s));
        } catch (Exception ex) { return ""; }
    }
    private static String title(String s) {
        return s.isEmpty() ? s : Character.toUpperCase(s.charAt(0))+s.substring(1).replace('_',' ').replace('-',' ');
    }
    private String status(JSONObject q) {
        if (confirmed(q)) return "Scope confirmed";
        return "ready".equals(q.optString("status"))?"Ready to send":title(q.optString("status"));
    }
    private static boolean confirmed(JSONObject q) {
        return !object(q,"provisional").isNull("confirmedAt") && q.isNull("invoiceNumber");
    }
    private interface Fetch<T> { T run() throws Exception; }
    private <T> void request(Fetch<T> call, Consumer<T> onSuccess) {
        if (working) return;
        working=true;
        busy.setVisibility(View.VISIBLE);
        final int screenId=generation;
        worker.execute(() -> {
            try {
                T reply=call.run();
                runOnUiThread(() -> {
                    if (screenId!=generation) return;
                    working=false;
                    busy.setVisibility(View.INVISIBLE);
                    onSuccess.accept(reply);
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (screenId!=generation) return;
                    working=false;
                    busy.setVisibility(View.INVISIBLE);
                    if (error instanceof OwnerApi.Problem && ((OwnerApi.Problem)error).status==401 && signedIn) {
                        reset("Your session expired. Sign in again.");
                        return;
                    }
                    if (activeQr!=null) {
                        codeImage.setVisibility(View.GONE);
                        expiry.setText("Status unavailable. Refresh the invoice before paying.");
                        activeQr=null;
                    }
                    warn(error instanceof OwnerApi.Problem ? error.getMessage() :
                        "Could not confirm the result. Check Tailscale and your PC, then refresh before retrying any changes.");
                });
            }
        });
    }
    private void login(boolean otp,String hint) {
        screen("QuoteDesk",null,null);
        section("Private owner workspace");
        LinearLayout box=card(page);
        text(box,otp?"Check your email":"Sign in",26,INK,true);
        note(box,otp?"Enter the code sent to your administrator address.":"Connect this phone and your PC to the same Tailscale account.");
        if (!hint.isEmpty()) text(box,hint,14,AMBER,true);
        EditText id=otp ? null : field(box,"Admin email","you@business.in",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,254);
        EditText secret=otp ? null : field(box,"Password","Password",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD,256);
        EditText code=field(box,otp?"Email code":"Authenticator code · if enabled","6 digits",InputType.TYPE_CLASS_NUMBER,6);
        action(box,otp?"Verify code":"Continue",true,() -> {
            if (otp ? value(code).length()!=6 : value(id).isEmpty() || secret.length()==0) {
                warn(otp?"Enter a six-digit code.":"Enter your administrator email and password.");
                return;
            }
            JSONObject payload=otp ? map("code",value(code)) : map("email",value(id),"password",secret.getText().toString(),"appCode",value(code));
            if (secret!=null) secret.setText("");
            code.setText("");
            request(() -> api.post("auth/direct/"+(otp?"email-otp":"login"),payload), result -> {
                if ("email-otp".equals(result.optString("step"))) { login(true,""); return; }
                if (!result.optBoolean("ok")) { warn("Sign-in is not complete."); return; }
                signedIn=true;
                screen("QuoteDesk",null,null);
                note(page,"Loading your workspace…");
                action(page,"Try sync again",true,() -> sync("Overview"));
                action(page,"Sign out",false,this::endSession);
                sync("Overview");
            });
        });
        if (otp) action(box,"Back to sign in",false,() -> reset(""));
        else {
            id.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
            id.setAutofillHints(View.AUTOFILL_HINT_USERNAME);
            secret.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
            secret.setAutofillHints(View.AUTOFILL_HINT_PASSWORD);
        }
        note(page,"Private preview  ·  Uses your existing records. The app does not store your password.");
    }
    private void reset(String reason) {
        signedIn=false;
        overview=new JSONObject();
        catalog=new JSONArray();
        query="";
        currentFilter="All";
        detail=null;
        if (dialog!=null) dialog.dismiss();
        worker.execute(api::clear);
        working=false;
        login(false,reason);
    }
    private void endSession() {
        worker.execute(() -> {
            try { api.post("auth/logout",new JSONObject()); }
            catch (Exception ignored) { /* No session is retained on this phone. */ }
            finally { api.clear(); }
        });
        reset("Signed out on this phone.");
    }
    private void sync(String tab) {
        request(() -> new JSONObject[]{api.get("quotes?view=overview"),api.get("ratecard")}, reply -> {
            overview=reply[0];
            catalog=array(reply[1],"catalog");
            if ("Quotes".equals(tab)) records();
            else if ("Ledger".equals(tab)) ledger();
            else home();
        });
    }

    private void metric(LinearLayout row,String label,String value,int tint,int accent,String filter) {
        LinearLayout tile=stack(false);
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(0,FILL,1);
        lp.setMargins(dp(3),dp(4),dp(3),dp(4));
        tile.setPadding(dp(12),dp(11),dp(10),dp(11));
        tile.setBackground(shape(tint,LINE,15));
        text(tile,label,13,accent,true);
        TextView total=text(tile,value,21,INK,true);
        total.setLines(1);
        total.setAutoSizeTextTypeUniformWithConfiguration(11,21,1,android.util.TypedValue.COMPLEX_UNIT_SP);
        row.addView(tile,lp);
        bind(tile,() -> openFilter(filter));
    }
    private void home() {
        screen("QuoteDesk",null,"Overview");
        JSONObject stats=object(overview,"stats"), totals=object(stats,"value"), setup=object(overview,"setup");
        section(object(setup,"company").optString("name","Owner workspace"));
        text(page,"Overview",27,INK,true);
        LinearLayout first=group(page,true), second=group(page,true);
        metric(first,"Total quoted",amount(totals,"quoted"),0xffe9f8f1,TEAL,"All");
        metric(first,"Invoiced",amount(totals,"accepted"),0xffe3f7f7,TEAL,"Invoices");
        metric(second,"Received",amount(totals,"paid"),0xffe8f2ff,BLUE,"Receipts");
        metric(second,"Outstanding",amount(totals,"pending"),0xfffff3df,AMBER,"Unpaid");
        LinearLayout review=card(page);
        pair(review,"Awaiting review",stats.optInt("pending")+"  ›");
        pair(review,"Payments to verify",object(stats,"payments").optInt("toVerify")+"  ›");
        bind(review,() -> openFilter("Review"));
        for (JSONObject notice:list(array(setup,"notices"))) {
            text(page,notice.optString("text")+" · "+date(notice.optString("at")),13,AMBER,true);
        }
        action(page,"＋  New quote",true,() -> editor(null));
        JSONArray top=array(stats,"topServices");
        JSONObject site=stats.optJSONObject("staticWebsite");
        if (site!=null || top.length()>0) section("Quick add · last 30 days");
        if (site!=null) action(page,"＋  "+site.optString("name")+" · "+amount(site,"fixedPrice"),false,() -> editor(site));
        for (JSONObject item:list(top)) {
            if (site!=null && item.optString("id").equals(site.optString("id"))) continue;
            action(page,"＋  "+item.optString("name")+" · "+item.optInt("count")+" sold",false,() -> editor(item));
        }
        section("Recent quotes");
        List<JSONObject> rows=list(array(overview,"quotes"));
        if (rows.isEmpty()) note(page,"Your first saved quote will appear here.");
        for (JSONObject q:rows.subList(0,Math.min(5,rows.size()))) showRow(page,q);
        action(page,"View all quotes",false,() -> openFilter("All"));
        action(page,"Sign out on this phone",false,this::endSession);
    }
    private void openFilter(String label) { currentFilter=label; query=""; records(); }
    private void showRow(LinearLayout parent,JSONObject q) {
        LinearLayout box=card(parent);
        String buyer=object(q,"client").optString("name","Client");
        pair(box,buyer,amount(object(q,"pricing"),"total"));
        text(box,q.optString("number")+"  ·  "+status(q),14,BLUE,true);
        if (!q.isNull("invoiceNumber")) note(box,q.optString("invoiceNumber")+"  ·  Due "+amount(q,"balance"));
        bind(box,() -> fetchRecord(q.optString("id")));
    }
    private boolean matches(JSONObject q) {
        String stage=q.optString("status");
        JSONObject buyer=object(q,"client");
        String all=buyer.optString("name")+" "+buyer.optString("company")+" "+q.optString("number")+" "+q.optString("invoiceNumber");
        if (!all.toLowerCase(Locale.ROOT).contains(query.toLowerCase(Locale.ROOT))) return false;
        switch(currentFilter) {
            case "Review": return "needs_review".equals(stage)||"ready".equals(stage)||confirmed(q)||array(q,"toVerify").length()>0;
            case "Sent": return "sent".equals(stage);
            case "Invoices": return !q.isNull("invoiceNumber");
            case "Unpaid": return q.optDouble("balance",0)>0;
            case "Receipts": return q.optDouble("paidAmount",0)>0;
            default: return true;
        }
    }
    private void records() {
        screen("Quotes",null,"Quotes");
        EditText search=field(page,"","Search buyer, quote or invoice",InputType.TYPE_CLASS_TEXT,100);
        search.setText(query);
        String[] labels={"All","Review","Sent","Invoices","Unpaid","Receipts"};
        Spinner filter=select(page,"Show",labels);
        filter.setSelection(Arrays.asList(labels).indexOf(currentFilter));
        LinearLayout results=group(page,false);
        Runnable render=() -> {
            results.removeAllViews();
            List<JSONObject> rows=list(array(overview,"quotes"));
            rows.removeIf(q -> !matches(q));
            note(results,rows.isEmpty()?"No matching records.":rows.size()+" records");
            appendPage(results,rows,0);
        };
        watch(search,s -> {query=s.trim(); render.run();});
        filter.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            public void onItemSelected(AdapterView<?> p,View v,int i,long l) {currentFilter=labels[i]; render.run();}
            public void onNothingSelected(AdapterView<?> p) { }
        });
        render.run();
    }
    private void appendPage(LinearLayout results,List<JSONObject> rows,int start) {
        int end=Math.min(start+25,rows.size());
        for (JSONObject q:rows.subList(start,end)) showRow(results,q);
        if (rows.size()>end) action(results,"Show more",false,() -> {
            results.removeViewAt(results.getChildCount()-1);
            appendPage(results,rows,end);
        });
    }
    private void ledger() {
        request(() -> api.get("admin/activity?view=transactions"), result -> {
            screen("Ledger",null,"Ledger");
            section("Latest financial activity");
            note(page,"Showing "+array(result,"rows").length()+" of "+result.optInt("total")+" entries · India time");
            for (JSONObject row:list(array(result,"rows"))) {
                LinearLayout box=card(page);
                pair(box,title(row.optString("event")),amount(row,"amount"));
                text(box,row.optString("invoice")+"  ·  "+row.optString("number"),14,BLUE,true);
                note(box,date(row.optString("at"))+"  ·  "+row.optString("actor"));
                bind(box,() -> fetchRecord(row.optString("quoteId")));
            }
        });
    }
    private void fetchRecord(String id) { request(() -> api.get("quotes/"+id),this::showRecord); }
    private void lines(LinearLayout box,JSONObject pricing) {
        for (JSONObject line:list(array(pricing,"lines"))) {
            pair(box,line.optInt("qty",1)+" × "+line.optString("description"),amount(line,"amount"));
            note(box,line.optString("scopeNote",""));
        }
        if (pricing.optDouble("contingency",0)>0) pair(box,"Buffer",amount(pricing,"contingency"));
        if (pricing.optDouble("rush",0)>0) pair(box,"Rush",amount(pricing,"rush"));
        if (pricing.optDouble("discount",0)>0) pair(box,"Discount","−"+amount(pricing,"discount"));
        pair(box,"Subtotal",amount(pricing,"subtotal"));
        pair(box,"GST · "+pricing.optString("gstPercent")+"%",amount(pricing,"gst"));
        text(box,"Total   "+amount(pricing,"total"),21,INK,true);
    }
    private void showRecord(JSONObject q) {
        detail=q;
        String id=q.optString("id"),stage=q.optString("status");
        screen(q.optString("number"),() -> sync("Quotes"),null);
        JSONObject client=object(q,"client"), price=object(q,"pricing"), estimate=object(q,"provisional");
        section(status(q));
        text(page,client.optString("name"),24,INK,true);
        for (String key:new String[]{"company","email","billingAddress","buyerGstin"}) note(page,client.optString(key,""));
        if (!q.isNull("invoiceNumber")) {
            LinearLayout invoice=card(page);
            text(invoice,q.optString("invoiceNumber"),17,BLUE,true);
            pair(invoice,"Received",amount(q,"paidAmount"));
            pair(invoice,"Outstanding",amount(q,"balance"));
            for (JSONObject payment:list(array(q,"payments"))) pair(invoice,date(payment.optString("at")),amount(payment,"amount"));
            JSONObject open=q.optJSONObject("activePayment");
            if (open!=null && !"open".equals(open.optString("status"))) {
                text(invoice,"Bank check required · "+title(open.optString("status")),14,AMBER,true);
                note(invoice,"Reconcile this payment on your PC before collecting again.");
            } else if (q.optDouble("balance",0)>0) {
                action(invoice,open==null?"Show next payment QR":"View active QR",true,() -> loadQr(q));
            }
        }
        section("Price breakdown");
        lines(card(page),price);
        if (confirmed(q)) text(page,"Final invoice due · "+date(estimate.optString("dueAt")),14,AMBER,true);
        if ("ready".equals(stage)||"needs_review".equals(stage)) {
            note(page,q.optString("reason",""));
            if (client.optString("email","").isEmpty()) note(page,"Add the client email on your PC before sending.");
            else action(page,"Approve quotation",true,() -> transition(q,"approve","Approve and publish?",
                "Check scope and price first. Local delivery does not send an email or create a public link."));
        } else if ("sent".equals(stage)) {
            if (confirmed(q)) action(page,"Finalise invoice",true,() -> transition(q,"finalize","Issue final invoice?","Confirm that the client approved this scope and amount."));
            else if (q.isNull("provisional")) action(page,"Record acceptance & issue invoice",true,() -> transition(q,"accept","Issue tax invoice?","Continue only with the client's confirmed acceptance."));
            else action(page,"Record scope confirmation",true,() -> transition(q,"accept","Scope approved?","Start the 48-hour target. This does not issue an invoice."));
        }
        action(page,"Refresh record",false,() -> fetchRecord(id));
        section("Activity");
        List<JSONObject> events=list(array(q,"events"));
        Collections.reverse(events);
        for (JSONObject e:events.subList(0,Math.min(12,events.size()))) {
            LinearLayout line=card(page);
            text(line,e.optString("text"),14,NAVY,false);
            note(line,date(e.optString("at")));
        }
    }
    private void transition(JSONObject q,String action,String title,String explanation) {
        JSONObject p=object(q,"pricing");
        String caption=q.optString("number")+"  ·  "+amount(p,"total")+"\n\n"+explanation;
        confirm(title,caption,"Confirm",() -> {
            String endpoint="quotes/"+q.optString("id");
            JSONObject payload=map("total",p.opt("total"),"revision",object(q,"provisional").opt("revision"));
            request(() -> {
                JSONObject current=api.get(endpoint);
                if (!current.optString("status").equals(q.optString("status")) ||
                        !object(current,"pricing").toString().equals(p.toString()) ||
                        !object(current,"client").toString().equals(object(q,"client").toString())) return current;
                return api.post(endpoint+"/"+action,payload);
            }, updated -> {
                showRecord(updated);
                if (updated.optString("status").equals(q.optString("status")) && !confirmed(updated)) {
                    warn("Record updated elsewhere. Check the current details before continuing.");
                }
            });
        });
    }

    // A working draft only exists in this screen. No buyer or price is copied from another quote.
    private void editor(JSONObject shortcut) {
        if (catalog.length()==0) { warn("Sync the rate card first."); return; }
        screen("New quote",() -> confirm("Discard this draft?","Nothing has been saved yet.","Discard",this::home),null);
        new Cart(shortcut);
    }
    private final class Cart {
        final LinkedHashMap<String,JSONObject> chosen=new LinkedHashMap<>();
        final LinearLayout basket, found;
        final EditText search, buyer, email, company, address, gstin, discount;
        final Spinner complexity,delivery,discountType,kind;
        final Button preview;
        Cart(JSONObject seed) {
            section("Services");
            basket=group(page,false);
            action(page,"＋ Add custom item",false,() -> editLine(null));
            search=field(page,"Search the rate card","Service, category or keyword",InputType.TYPE_CLASS_TEXT,100);
            found=group(page,false);
            watch(search,x -> find());
            if (seed!=null) {
                for (JSONObject item:list(catalog)) {
                    if (item.optString("id").equals(seed.optString("id"))) { add(item); break; }
                }
            }
            render();
            find();
            section("Bill to");
            LinearLayout box=card(page);
            buyer=field(box,"Client name","Name",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_CAP_WORDS,80);
            email=field(box,"Email · needed to send","client@business.in",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,254);
            company=field(box,"Company · optional","Business name",InputType.TYPE_CLASS_TEXT,120);
            address=field(box,"Billing address · optional","Street, city, PIN",InputType.TYPE_CLASS_TEXT,220);
            gstin=field(box,"GSTIN · if registered","15 characters",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS,15);
            section("Terms & discount");
            LinearLayout prices=card(page);
            complexity=select(prices,"Complexity · hourly services","Medium","Low","High");
            delivery=select(prices,"Delivery","Normal","Rush");
            discountType=select(prices,"Admin discount · before GST","No discount","Percentage (%)","Fixed amount (₹)","Returning client");
            discount=field(prices,"","Amount off",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_FLAG_DECIMAL,12);
            discount.setVisibility(View.GONE);
            discountType.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                public void onItemSelected(AdapterView<?> parent,View v,int i,long id) {
                    discount.setVisibility(i==1||i==2?View.VISIBLE:View.GONE);
                    discount.setHint(i==1?"Percent off":"Whole rupees off");
                    discount.setText("");
                }
                public void onNothingSelected(AdapterView<?> p) { }
            });
            kind=select(prices,"Document","Standard quotation","Working estimate · 48h");
            note(prices,"After confirmation, finalise working estimates within 48 hours. A change to the scope requires new approval.");
            preview=action(page,"Review price & GST",true,this::review);
            note(page,"Uses your rate card and approved prices. No automatic sending.");
        }
        void find() {
            found.removeAllViews();
            String needle=value(search).toLowerCase(Locale.ROOT);
            List<JSONObject> items=list(catalog);
            items.removeIf(o -> !(o.optString("name")+" "+o.optString("keywords")+" "+o.optString("id")+" "+o.optString("category"))
                    .toLowerCase(Locale.ROOT).contains(needle));
            if (items.isEmpty()) { note(found,"No matches. Add a custom item above."); return; }
            suggestions(items,0);
        }
        void suggestions(List<JSONObject> items,int first) {
            int end=Math.min(first+(first==0?3:12),items.size());
            for (JSONObject item:items.subList(first,end)) {
                LinearLayout suggestion=card(found);
                LinearLayout row=group(suggestion,true);
                stretch(text(row,item.optString("name"),15,NAVY,true));
                text(row,"＋",20,BLUE,true);
                note(suggestion,item.optString("category")+"  ·  "+(item.optDouble("fixedPrice",0)>0 ?
                    amount(item,"fixedPrice")+" / "+item.optString("unit") : "Rate card · per "+item.optString("unit")));
                bind(suggestion,() -> { add(item); render(); scroll.smoothScrollTo(0,0); });
            }
            if (end<items.size()) action(found,"More services ("+(items.size()-end)+")",false,() -> {
                found.removeViewAt(found.getChildCount()-1);
                suggestions(items,end);
            });
        }
        void add(JSONObject item) {
            String key=item.optString("id");
            JSONObject line=chosen.get(key);
            if (line!=null) change(key,1);
            else chosen.put(key,map("id",key,"description",item.optString("name"),"unit",item.optString("unit"),"qty",1));
        }
        void change(String key,int delta) {
            JSONObject item=chosen.get(key);
            int qty=item.optInt("qty")+delta;
            if (qty<=0) chosen.remove(key);
            else if (qty<=1000) {
                try { item.put("qty",qty); } catch(JSONException e) { warn("Check quantity."); }
            }
        }
        void render() {
            basket.removeAllViews();
            if (chosen.isEmpty()) note(basket,"Tap a service below or enter your own price.");
            for (String key:chosen.keySet()) {
                JSONObject item=chosen.get(key);
                LinearLayout box=card(basket);
                text(box,item.optString("description"),16,INK,true);
                note(box,(item.has("unitPrice")?amount(item,"unitPrice"):"Rate card")+" / "+item.optString("unit"));
                LinearLayout qty=group(box,true);
                action(qty,"−",false,() -> { change(key,-1); render(); }).setContentDescription("Decrease or remove");
                TextView count=text(qty,"  "+item.optInt("qty")+"  ",16,INK,true);
                count.setGravity(Gravity.CENTER);
                action(qty,"＋",false,() -> { change(key,1); render(); }).setContentDescription("Increase");
                stretch(text(qty," ",12,INK,false));
                action(qty,"Edit price",false,() -> editLine(item));
            }
        }
        void editLine(JSONObject line) {
            boolean custom=line==null||line.optBoolean("custom");
            LinearLayout fields=stack(false);
            fields.setPadding(dp(20),0,dp(20),dp(12));
            EditText description=field(fields,"Item","Service name",InputType.TYPE_CLASS_TEXT,120);
            EditText price=field(fields,"Unit price (₹)",custom?"Whole rupees":"Blank = rate card",InputType.TYPE_CLASS_NUMBER,9);
            EditText qty=field(fields,"Quantity","1",InputType.TYPE_CLASS_NUMBER,4);
            EditText unit=field(fields,"Unit","item",InputType.TYPE_CLASS_TEXT,30);
            description.setEnabled(custom);
            unit.setEnabled(custom);
            if (line!=null) {
                description.setText(line.optString("description"));
                price.setText(line.optString("unitPrice",""));
                unit.setText(line.optString("unit"));
            }
            qty.setText(line==null?"1":line.optString("qty"));
            note(fields,"Only on this quote. Manual prices do not change the rate card.");
            ScrollView pane=new ScrollView(MainActivity.this);
            pane.addView(fields);
            dialog=new AlertDialog.Builder(MainActivity.this).setTitle(line==null?"Add item":"Edit item")
                    .setView(pane).setNegativeButton("Cancel",null).setPositiveButton("Apply",null).show();
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
                if (value(description).isEmpty()) { description.setError("Name required"); return; }
                int count=parseInteger(qty);
                int rate=parseInteger(price);
                if (count<1||count>1000) { qty.setError("Enter 1 to 1,000"); return; }
                if ((custom||!value(price).isEmpty()) && (rate<1||(long)rate*count>100000000)) {
                    price.setError("Enter a positive unit price within the line limit."); return;
                }
                String key=line!=null?line.optString("id"):"custom_"+UUID.randomUUID().toString().substring(0,8);
                chosen.put(key,map("id",key,"custom",custom,"description",value(description),"qty",count,
                        "unit",value(unit).isEmpty()?"item":value(unit),"unitPrice",rate>0?rate:null));
                dialog.dismiss();
                render();
            });
        }
        int parseInteger(EditText v) {
            try { return Integer.parseInt(value(v)); } catch(Exception ex) { return 0; }
        }
        void review() {
            if (chosen.isEmpty()) { warn("Select at least one service or add a custom item."); return; }
            if (value(buyer).isEmpty()) { buyer.requestFocus(); buyer.setError("Enter the client name"); return; }
            JSONArray items=new JSONArray(),custom=new JSONArray();
            for (JSONObject row:chosen.values()) {
                if (row.optBoolean("custom")) custom.put(row);
                else items.put(map("id",row.opt("id"),"qty",row.opt("qty"),"unitPrice",row.opt("unitPrice")));
            }
            int disc=discountType.getSelectedItemPosition();
            JSONObject adjust=null;
            if (disc==1||disc==2) {
                try {
                    double amount=Double.parseDouble(value(discount));
                    if (!Double.isFinite(amount)||amount<=0) throw new NumberFormatException();
                    adjust=map("kind",disc==1?"percent":"fixed","value",amount);
                } catch(NumberFormatException ex) { discount.setError("Enter a positive discount"); return; }
            }
            JSONObject draft=map("name",value(buyer),"email",value(email),"company",value(company),
                    "billingAddress",value(address),"buyerGstin",value(gstin),"autoSend",false,"useAssistant",false,
                    "mode","catalog","source","manual","items",items,"custom",custom,
                    "complexity",complexity.getSelectedItem().toString().toLowerCase(Locale.ROOT),
                    "urgency",delivery.getSelectedItemPosition()==0?"normal":"rush","adjustment",adjust,
                    "returning",disc==3,"documentMode",kind.getSelectedItemPosition()==0?"standard":"provisional");
            request(() -> api.post("price",draft), reply -> {
                LinearLayout breakdown=stack(false);
                breakdown.setPadding(dp(21),dp(10),dp(21),dp(14));
                note(breakdown,draft.optString("name")+" · "+kind.getSelectedItem());
                lines(breakdown,reply);
                note(breakdown,"Save for review only. Nothing is sent to the client.");
                ScrollView pane=new ScrollView(MainActivity.this);
                pane.addView(breakdown);
                dialog=new AlertDialog.Builder(MainActivity.this).setTitle("Review quote").setView(pane)
                    .setNegativeButton("Back",null).setPositiveButton("Save draft",(d,i) -> {
                        currentFilter="All";
                        query="";
                        request(() -> api.post("inquiries",draft), q -> {
                            showRecord(q);
                            if (object(q,"pricing").optDouble("total")!=reply.optDouble("total")) {
                                warn("Rates changed. Check the updated draft total before approving.");
                            }
                        });
                    }).show();
            });
        }
    }

    private Bitmap renderCode(JSONObject qr) throws Exception {
        if (!"open".equals(qr.optString("status")) || !Instant.parse(qr.getString("expiresAt")).isAfter(Instant.now())) {
            throw new OwnerApi.Problem(409,"QR inactive. Refresh this invoice.");
        }
        if ("upi".equals(qr.optString("gateway"))) {
            Map<EncodeHintType,Object> hints=new EnumMap<>(EncodeHintType.class);
            hints.put(EncodeHintType.MARGIN,4);
            hints.put(EncodeHintType.ERROR_CORRECTION,ErrorCorrectionLevel.M);
            BitMatrix matrix=new QRCodeWriter().encode(OwnerApi.upi(qr),BarcodeFormat.QR_CODE,720,720,hints);
            int w=matrix.getWidth();
            int[] pixels=new int[w*w];
            for(int y=0;y<w;y++) {
                for(int x=0;x<w;x++) pixels[y*w+x]=matrix.get(x,y)?Color.BLACK:WHITE;
            }
            return Bitmap.createBitmap(pixels,w,w,Bitmap.Config.ARGB_8888);
        }
        byte[] data=OwnerApi.providerImage(qr);
        BitmapFactory.Options bounds=new BitmapFactory.Options();
        bounds.inJustDecodeBounds=true;
        BitmapFactory.decodeByteArray(data,0,data.length,bounds);
        if (bounds.outWidth<=0 || bounds.outHeight<=0 || bounds.outWidth>2048 || bounds.outHeight>2048) {
            throw new OwnerApi.Problem(502,"Could not display this QR. Check it on the PC.");
        }
        Bitmap image=BitmapFactory.decodeByteArray(data,0,data.length);
        if (image==null) throw new OwnerApi.Problem(502,"QR unavailable.");
        return image;
    }
    private void loadQr(JSONObject q) {
        String path="quotes/"+q.optString("id");
        request(() -> {
            JSONObject qr=api.post(path+"/qr",map("expectedPaid",q.optDouble("paidAmount",0))).getJSONObject("qr");
            return new android.util.Pair<>(qr,renderCode(qr));
        }, result -> {
            screen("Collect payment",() -> fetchRecord(q.optString("id")),null);
            activeQr=result.first;
            LinearLayout box=card(page);
            text(box,q.optString("invoiceNumber")+" · "+activeQr.optString("milestone"),14,MUTED,true);
            text(box,amount(activeQr,"amount"),30,INK,true);
            codeImage=new ImageView(this);
            codeImage.setContentDescription("Payment QR for "+amount(activeQr,"amount"));
            codeImage.setImageBitmap(result.second);
            codeImage.setVisibility(View.INVISIBLE);
            box.addView(codeImage,FILL,dp(260));
            text(box,activeQr.isNull("upiId")?"Razorpay":activeQr.optString("upiId"),17,NAVY,true);
            note(box,activeQr.optString("ref"));
            expiry=text(box,"Checking current status…",15,TEAL,true);
            note(box,"Check the payee in the UPI app. A scan is not a receipt. Direct UPI needs bank verification on the PC.");
            action(page,"Back to invoice",false,() -> fetchRecord(q.optString("id")));
            if (visible) { tick(); checkQr(); }
        });
    }
    private void tick() {
        if (activeQr==null || !visible) return;
        long ms=Instant.parse(activeQr.optString("expiresAt")).toEpochMilli()-System.currentTimeMillis();
        if (ms<=0) {
            codeImage.setVisibility(View.GONE);
            expiry.setText("QR expired. Confirm the bank result before retrying.");
            activeQr=null;
            return;
        }
        long seconds=(ms+999)/1000;
        expiry.setText(String.format(Locale.ENGLISH,"Awaiting confirmation · %d:%02d",seconds/60,seconds%60));
        timer.postDelayed(this::tick,Math.min(ms,1000));
    }
    private void checkQr() {
        if (activeQr==null || !visible) return;
        if (working) {
            timer.postDelayed(this::checkQr,1000);
            return;
        }
        JSONObject qr=activeQr;
        String path="quotes/"+detail.optString("id");
        request(() -> "upi".equals(qr.optString("gateway")) ? api.get(path) : api.post(path+"/check-qr",
                map("requestId",qr.optString("id"),"automatic",true)), updated -> {
            if (qr!=activeQr||!visible) return;
            JSONObject state=object(updated,"activePayment");
            if (!qr.optString("id").equals(state.optString("id")) || !"open".equals(state.optString("status")) ||
                    updated.optDouble("paidAmount",0)!=detail.optDouble("paidAmount",0) ||
                    !Instant.parse(qr.optString("expiresAt")).isAfter(Instant.now())) {
                showRecord(updated);
                return;
            }
            codeImage.setVisibility(View.VISIBLE);
            timer.removeCallbacksAndMessages(null);
            tick();
            timer.postDelayed(this::checkQr,12000);
        });
    }
}
